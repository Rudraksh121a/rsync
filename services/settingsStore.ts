export interface RDropSettings {
  deviceName: string;
  requirePin: boolean;
  requireApproval: boolean;
  saveFolderUri: string | null;
  saveFolderLabel: string;
}

export interface SettingsStorageDriver {
  readText(): Promise<string | null>;
  writeText(content: string): Promise<void>;
}

export const DEFAULT_SAVE_FOLDER_LABEL = 'Downloads/RSync';

export class SettingsStore {
  private settings: RDropSettings;
  private listeners = new Set<(next: RDropSettings) => void>();
  private loaded = false;

  constructor(
    initial: Omit<RDropSettings, 'saveFolderUri' | 'saveFolderLabel'> &
      Partial<Pick<RDropSettings, 'saveFolderUri' | 'saveFolderLabel'>>,
    private readonly driver?: SettingsStorageDriver
  ) {
    this.settings = {
      deviceName: initial.deviceName,
      requirePin: initial.requirePin,
      requireApproval: initial.requireApproval,
      saveFolderUri: initial.saveFolderUri ?? null,
      saveFolderLabel: initial.saveFolderLabel ?? DEFAULT_SAVE_FOLDER_LABEL,
    };
  }

  async load(): Promise<RDropSettings> {
    if (this.loaded || !this.driver) return this.settings;
    this.loaded = true;
    try {
      const raw = await this.driver.readText();
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RDropSettings>;
        this.settings = {
          ...this.settings,
          requirePin:
            typeof parsed.requirePin === 'boolean' ? parsed.requirePin : this.settings.requirePin,
          requireApproval:
            typeof parsed.requireApproval === 'boolean'
              ? parsed.requireApproval
              : this.settings.requireApproval,
          saveFolderUri:
            typeof parsed.saveFolderUri === 'string' && parsed.saveFolderUri.length > 0
              ? parsed.saveFolderUri
              : null,
          saveFolderLabel:
            typeof parsed.saveFolderLabel === 'string' && parsed.saveFolderLabel.length > 0
              ? parsed.saveFolderLabel
              : DEFAULT_SAVE_FOLDER_LABEL,
        };
        this.emit();
      }
    } catch {
      // Ignore corrupt or missing settings file cleanly
    }
    return this.settings;
  }

  get(): RDropSettings {
    return this.settings;
  }

  update(patch: Partial<RDropSettings>): RDropSettings {
    this.settings = { ...this.settings, ...patch };
    this.emit();
    if (this.driver) {
      void this.driver.writeText(JSON.stringify(this.settings));
    }
    return this.settings;
  }

  subscribe(listener: (next: RDropSettings) => void): () => void {
    this.listeners.add(listener);
    listener(this.settings);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.settings);
    }
  }
}
