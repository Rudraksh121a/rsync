import * as Device from 'expo-device';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Linking, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { pickSaveFolder } from '../../modules/local-server';
import {
  checkMissingPermissions,
  requestMissingPermissions,
  type RequiredPermissionInfo,
} from '../../services/permissions';
import { getRDropRuntime } from '../../services/rdropRuntime';
import { DEFAULT_SAVE_FOLDER_LABEL } from '../../services/settingsStore';
import { themeColors } from '../../shared/theme';
import { PermissionPromptModal } from '@/components/PermissionPromptModal';

export default function SettingsScreen() {
  const defaultName = Device.modelName ?? Device.deviceName ?? 'Android Device';
  const runtime = useMemo(() => getRDropRuntime(defaultName), [defaultName]);
  const [settings, setSettings] = useState(() => runtime.settings.get());
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderMessage, setFolderMessage] = useState<string | null>(null);
  const [missingPermissions, setMissingPermissions] = useState<RequiredPermissionInfo[]>([]);
  const [permissionModalOpen, setPermissionModalOpen] = useState(false);
  const [permissionPermanentlyDenied, setPermissionPermanentlyDenied] = useState(false);
  const [permissionBusy, setPermissionBusy] = useState(false);

  const refreshPermissions = useCallback(async () => {
    if (Platform.OS !== 'android') return;
    const missing = await checkMissingPermissions();
    setMissingPermissions(missing);
    if (missing.length === 0) {
      setPermissionPermanentlyDenied(false);
    }
  }, []);

  useEffect(() => {
    const unsub = runtime.settings.subscribe(setSettings);
    void refreshPermissions();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshPermissions();
      }
    });
    return () => {
      unsub();
      appSub.remove();
    };
  }, [runtime, refreshPermissions]);

  const handleSelectFolder = async () => {
    if (folderBusy) return;
    setFolderBusy(true);
    setFolderMessage(null);
    try {
      const picked = await pickSaveFolder();
      if (!picked) return;
      runtime.settings.update({
        saveFolderUri: picked.uri,
        saveFolderLabel: picked.label,
      });
      setFolderMessage(`Save folder updated to ${picked.label}`);
    } catch (err) {
      setFolderMessage(err instanceof Error ? err.message : 'Unable to select folder');
    } finally {
      setFolderBusy(false);
    }
  };

  const handleResetDefaultFolder = () => {
    runtime.settings.update({
      saveFolderUri: null,
      saveFolderLabel: DEFAULT_SAVE_FOLDER_LABEL,
    });
    setFolderMessage(`Reset to default (${DEFAULT_SAVE_FOLDER_LABEL})`);
  };

  const handleAllowPermissions = async () => {
    if (permissionBusy) return;
    setPermissionBusy(true);
    try {
      const outcome = await requestMissingPermissions(missingPermissions);
      setMissingPermissions(outcome.stillMissing);
      setPermissionPermanentlyDenied(outcome.permanentlyDenied);
      if (outcome.allGranted) {
        setPermissionModalOpen(false);
      }
    } finally {
      setPermissionBusy(false);
    }
  };

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{ padding: 14, gap: 16, paddingBottom: 32 }}>
      <PermissionPromptModal
        visible={permissionModalOpen}
        missingPermissions={missingPermissions}
        permanentlyDenied={permissionPermanentlyDenied}
        busy={permissionBusy}
        onAllow={() => void handleAllowPermissions()}
        onOpenSettings={() => {
          void Linking.openSettings();
        }}
        onDismiss={() => setPermissionModalOpen(false)}
      />

      <View className="gap-1.5">
        <Text className="px-1 text-[11px] font-bold uppercase tracking-wider text-label">
          Security & Pairing
        </Text>
        <View
          className="overflow-hidden rounded-2xl bg-white"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <View className="flex-row items-center justify-between px-4 py-3.5">
            <View className="flex-1 pr-3">
              <Text className="text-sm font-semibold text-black">
                Require Pairing PIN / QR Secret
              </Text>
              <Text className="mt-0.5 text-xs text-label">
                Protect browser access with a 6-digit PIN and session token
              </Text>
            </View>
            <Switch
              value={settings.requirePin}
              onValueChange={(value) => {
                runtime.settings.update({ requirePin: value });
              }}
              trackColor={{ false: '#CFD6DA', true: themeColors.primary }}
              thumbColor={themeColors.white}
            />
          </View>

          <View
            className="flex-row items-center justify-between px-4 py-3.5"
            style={{ borderTopWidth: 1, borderTopColor: '#E6EBEE' }}>
            <View className="flex-1 pr-3">
              <Text className="text-sm font-semibold text-black">
                Require Receiver Approval
              </Text>
              <Text className="mt-0.5 text-xs text-label">
                Prompt Allow / Reject before saving uploads from unapproved peers
              </Text>
            </View>
            <Switch
              value={settings.requireApproval}
              onValueChange={(value) => {
                runtime.settings.update({ requireApproval: value });
              }}
              trackColor={{ false: '#CFD6DA', true: themeColors.primary }}
              thumbColor={themeColors.white}
            />
          </View>
        </View>
      </View>

      <View className="gap-1.5">
        <Text className="px-1 text-[11px] font-bold uppercase tracking-wider text-label">
          Storage & Sessions
        </Text>
        <View
          className="overflow-hidden rounded-2xl bg-white"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <View className="px-4 py-3.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-sm font-medium text-label">Save Folder</Text>
              <Text className="flex-1 text-right text-sm font-bold text-black" numberOfLines={1}>
                {settings.saveFolderLabel}
              </Text>
            </View>
            <Text className="mt-1 text-[11px] text-label">
              Default is Downloads/RSync, or select any existing folder on your device.
            </Text>

            <View className="mt-3 flex-row gap-2">
              <Pressable
                onPress={() => void handleSelectFolder()}
                disabled={folderBusy}
                hitSlop={6}
                style={({ pressed }) => ({ opacity: folderBusy ? 0.65 : pressed ? 0.8 : 1 })}
                className="flex-1 items-center justify-center rounded-xl bg-primary py-2.5">
                <Text className="text-xs font-semibold text-white">
                  {folderBusy ? 'Opening...' : 'Select Folder'}
                </Text>
              </Pressable>

              {settings.saveFolderUri ? (
                <Pressable
                  onPress={handleResetDefaultFolder}
                  hitSlop={6}
                  style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
                  className="items-center justify-center rounded-xl bg-background px-3.5 py-2.5">
                  <Text className="text-xs font-semibold text-primary">Use Default</Text>
                </Pressable>
              ) : null}
            </View>

            {folderMessage ? (
              <Text className="mt-2 text-[11px] font-semibold text-primary">{folderMessage}</Text>
            ) : null}
          </View>
          <View
            className="px-4 py-3"
            style={{ borderTopWidth: 1, borderTopColor: '#E6EBEE' }}>
            <Text className="text-xs leading-4 text-label">
              Each server run is a temporary session. Stopping the server clears all chat messages
              and deletes unsaved received files. Tap Save on any file to save it directly into{' '}
              {settings.saveFolderLabel}.
            </Text>
          </View>
        </View>
      </View>

      {Platform.OS === 'android' ? (
        <View className="gap-1.5">
          <Text className="px-1 text-[11px] font-bold uppercase tracking-wider text-label">
            Permissions
          </Text>
          <View
            className="flex-row items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3.5"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <View className="flex-1">
              <Text className="text-sm font-semibold text-black">
                {missingPermissions.length === 0
                  ? 'All Permissions Granted'
                  : `${missingPermissions.length} Permission${missingPermissions.length === 1 ? '' : 's'} Needed`}
              </Text>
              <Text className="mt-0.5 text-xs text-label">
                {missingPermissions.length === 0
                  ? 'Notifications and storage access are ready.'
                  : missingPermissions.map((p) => p.title).join(', ')}
              </Text>
            </View>

            {missingPermissions.length > 0 ? (
              <Pressable
                onPress={() => setPermissionModalOpen(true)}
                hitSlop={8}
                style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
                className="rounded-xl bg-primary px-3.5 py-2">
                <Text className="text-xs font-semibold text-white">Allow</Text>
              </Pressable>
            ) : (
              <View className="rounded-full bg-background px-2.5 py-1">
                <Text className="text-[11px] font-bold text-primary">OK</Text>
              </View>
            )}
          </View>
        </View>
      ) : null}

      <Text className="px-1 text-center text-[11px] text-label">
        Security changes take effect the next time you tap Start on the Share tab.
      </Text>
    </ScrollView>
  );
}
