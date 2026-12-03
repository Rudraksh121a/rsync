import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_SAVE_FOLDER_LABEL,
  SettingsStore,
  type SettingsStorageDriver,
} from '../../services/settingsStore';

function createMemoryDriver(initial: string | null = null): SettingsStorageDriver {
  let content = initial;
  return {
    async readText() {
      return content;
    },
    async writeText(next: string) {
      content = next;
    },
  };
}

describe('services/settingsStore', () => {
  it('uses Downloads/RSync by default and persists custom folder updates', async () => {
    const driver = createMemoryDriver();
    const store = new SettingsStore(
      {
        deviceName: 'Pixel 8',
        requirePin: true,
        requireApproval: true,
      },
      driver
    );

    expect(store.get().saveFolderUri).toBeNull();
    expect(store.get().saveFolderLabel).toBe(DEFAULT_SAVE_FOLDER_LABEL);

    store.update({
      saveFolderUri: 'content://com.android.externalstorage.documents/tree/primary%3ADownload%2FWork',
      saveFolderLabel: 'Download/Work',
      requirePin: false,
    });

    const reloaded = new SettingsStore(
      {
        deviceName: 'Pixel 8',
        requirePin: true,
        requireApproval: true,
      },
      driver
    );
    const loaded = await reloaded.load();
    expect(loaded.saveFolderUri).toBe(
      'content://com.android.externalstorage.documents/tree/primary%3ADownload%2FWork'
    );
    expect(loaded.saveFolderLabel).toBe('Download/Work');
    expect(loaded.requirePin).toBe(false);
  });
});
