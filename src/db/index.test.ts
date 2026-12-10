import { beforeEach, describe, expect, it } from 'vitest';
import {
  countGroupChannels,
  db,
  deleteCopiesInvolvingChannels,
  deleteGroup,
  getChannel,
  getCopiesBySourceMessage,
  getGroupByName,
  getGroupChannels,
  getWebhook,
  insertChannel,
  insertCopy,
  insertGroup,
  insertWebhook,
  normalizeChannelLanguages,
  renameGroup,
  type NewCopy,
} from '@/db/index.js';

beforeEach(() => {
  db.exec('DELETE FROM copies; DELETE FROM webhooks; DELETE FROM channels; DELETE FROM groups;');
});

describe('db writes and reads', () => {
  it('stores groups, channels, webhooks and copies', () => {
    const group = insertGroup('guild-1', 'group1');
    const channel = insertChannel('guild-1', 'chan-en', group.id, 'en');
    insertChannel('guild-1', 'chan-fr', group.id, 'fr');
    const webhook = insertWebhook('chan-en', 'wh-1', 'token-1');

    expect(group).toMatchObject({ guild_id: 'guild-1', name: 'group1' });
    expect(channel).toEqual({
      guild_id: 'guild-1',
      channel_id: 'chan-en',
      group_id: group.id,
      lang: 'en',
    });
    expect(webhook).toEqual({
      channel_id: 'chan-en',
      webhook_id: 'wh-1',
      webhook_token: 'token-1',
    });
    expect(getChannel('chan-en')?.lang).toBe('en');
    expect(getWebhook('chan-en')?.webhook_id).toBe('wh-1');
    expect(getGroupChannels(group.id).map((c) => c.channel_id)).toEqual([
      'chan-en',
      'chan-fr',
    ]);

    const copy: NewCopy = {
      source_message_id: 'm1',
      source_channel_id: 'chan-en',
      source_author_id: 'author-1',
      target_channel_id: 'chan-fr',
      target_message_id: 'copy-1',
    };
    insertCopy(copy);
    insertCopy({ ...copy, target_message_id: 'copy-2' });

    expect(
      getCopiesBySourceMessage('m1').map((row) => row.target_message_id),
    ).toEqual(['copy-1', 'copy-2']);
  });

  it('creates indexes for copies channel cleanup', () => {
    const indexes = db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'copies'",
      )
      .all()
      .map((row) => row.name);

    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_copies_source_channel',
        'idx_copies_target_channel',
      ]),
    );
  });

  it('renames a group, persists the name and keeps channels attached', () => {
    const group = insertGroup('guild-1', 'group1');
    insertChannel('guild-1', 'chan-en', group.id, 'en');

    const renamed = renameGroup(group.id, 'group2');

    expect(renamed).toMatchObject({ id: group.id, guild_id: 'guild-1', name: 'group2' });
    expect(getGroupByName('guild-1', 'group2')?.id).toBe(group.id);
    expect(getGroupByName('guild-1', 'group1')).toBeUndefined();
    expect(getChannel('chan-en')?.group_id).toBe(group.id);
  });

  it('rejects renaming a group to a name already used in the guild', () => {
    const first = insertGroup('guild-1', 'first');
    insertGroup('guild-1', 'second');

    expect(() => renameGroup(first.id, 'second')).toThrow(/UNIQUE/i);
    expect(getGroupByName('guild-1', 'first')?.id).toBe(first.id);
  });

  it('cascades channel deletion when a group is removed', () => {
    const group = insertGroup('guild-1', 'group1');
    insertChannel('guild-1', 'chan-en', group.id, 'en');
    insertChannel('guild-1', 'chan-fr', group.id, 'fr');
    expect(countGroupChannels(group.id)).toBe(2);

    expect(deleteGroup(group.id)).toBe(1);

    expect(getChannel('chan-en')).toBeUndefined();
    expect(getChannel('chan-fr')).toBeUndefined();
    expect(countGroupChannels(group.id)).toBe(0);
  });

  it('enforces UNIQUE(source_message_id, target_channel_id, target_message_id)', () => {
    const copy: NewCopy = {
      source_message_id: 'm1',
      source_channel_id: 'chan-en',
      source_author_id: 'author-1',
      target_channel_id: 'chan-fr',
      target_message_id: 'copy-1',
    };
    insertCopy(copy);
    expect(() => insertCopy(copy)).toThrow(/UNIQUE/i);
  });

  it('removes copies involving any channel of a group', () => {
    const copy: NewCopy = {
      source_message_id: 'm1',
      source_channel_id: 'chan-en',
      source_author_id: 'author-1',
      target_channel_id: 'chan-fr',
      target_message_id: 'copy-1',
    };
    insertCopy(copy);
    expect(deleteCopiesInvolvingChannels(['chan-en'])).toBe(1);
    expect(getCopiesBySourceMessage('m1')).toEqual([]);
  });
});

describe('language code migration', () => {
  it('rewrites legacy channel language codes idempotently', () => {
    const group = insertGroup('guild-1', 'group1');
    const insertLegacy = db.prepare<[string, string, number, string]>(
      'INSERT INTO channels (guild_id, channel_id, group_id, lang) VALUES (?, ?, ?, ?)',
    );
    const legacy: Array<[string, string]> = [
      ['chan-hans', 'zh-Hans'],
      ['chan-cn', 'zh-CN'],
      ['chan-tw', 'zh-TW'],
      ['chan-us', 'en-US'],
      ['chan-br', 'pt-BR'],
      ['chan-no', 'no'],
      ['chan-iw', 'iw'],
      ['chan-jw', 'jw'],
      ['chan-tl', 'tl'],
      ['chan-ny', 'ny'],
      ['chan-mn', 'mn'],
      ['chan-sr', 'sr'],
      ['chan-unknown', 'xx-YY'],
    ];
    for (const [channelId, lang] of legacy) {
      insertLegacy.run('guild-1', channelId, group.id, lang);
    }

    expect(normalizeChannelLanguages(db)).toBe(12);

    const expected: Record<string, string> = {
      'chan-hans': 'zh-hans',
      'chan-cn': 'zh-hans',
      'chan-tw': 'zh-hant',
      'chan-us': 'en',
      'chan-br': 'pt',
      'chan-no': 'nb',
      'chan-iw': 'he',
      'chan-jw': 'jv',
      'chan-tl': 'fil',
      'chan-ny': 'nya',
      'chan-mn': 'mn-cyrl',
      'chan-sr': 'sr-cyrl',
      'chan-unknown': 'xx-YY',
    };
    for (const [channelId, lang] of Object.entries(expected)) {
      expect(getChannel(channelId)?.lang).toBe(lang);
    }

    expect(normalizeChannelLanguages(db)).toBe(0);
    for (const [channelId, lang] of Object.entries(expected)) {
      expect(getChannel(channelId)?.lang).toBe(lang);
    }
  });
});
