import { describe, expect, it } from 'bun:test';
import serverInfoFixture from '../../shared/contracts/server-info.json';
import sharedFilesFixture from '../../shared/contracts/shared-files.json';
import textItemFixture from '../../shared/contracts/text-item.json';
import { isServerInfo, isSharedFileMeta, isTextItem } from '../../shared/protocol';

describe('shared/contracts golden fixtures', () => {
  it('validates server-info.json against protocol contract', () => {
    expect(isServerInfo(serverInfoFixture)).toBe(true);
  });

  it('validates shared-files.json against protocol contract', () => {
    expect(Array.isArray(sharedFilesFixture.items)).toBe(true);
    for (const item of sharedFilesFixture.items) {
      expect(isSharedFileMeta(item)).toBe(true);
    }
  });

  it('validates text-item.json against protocol contract', () => {
    expect(isTextItem(textItemFixture)).toBe(true);
  });
});
