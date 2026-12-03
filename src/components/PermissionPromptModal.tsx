import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import type { RequiredPermissionInfo } from '../../services/permissions';

interface PermissionPromptModalProps {
  visible: boolean;
  missingPermissions: RequiredPermissionInfo[];
  permanentlyDenied: boolean;
  busy?: boolean;
  onAllow: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}

export function PermissionPromptModal({
  visible,
  missingPermissions,
  permanentlyDenied,
  busy = false,
  onAllow,
  onOpenSettings,
  onDismiss,
}: PermissionPromptModalProps) {
  if (!visible || missingPermissions.length === 0) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onDismiss}>
      <View
        className="flex-1 items-center justify-center px-5"
        style={{ backgroundColor: 'rgba(18, 24, 28, 0.62)' }}>
        <View
          className="w-full max-w-md rounded-2xl bg-white p-5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-lg font-bold text-black">Allow RSync Permissions</Text>
          <Text className="mt-1 text-xs leading-4 text-label">
            {permanentlyDenied
              ? 'Permission was denied earlier. Open Android App Settings to enable it so RSync works smoothly.'
              : 'RSync needs permission to keep sharing active and save received files. Tap Allow below to open the Android permission prompt.'}
          </Text>

          <View className="mt-3 gap-2 rounded-xl bg-background p-3">
            {missingPermissions.map((item) => (
              <View key={item.permission} className="gap-0.5">
                <Text className="text-xs font-bold text-black">{item.title}</Text>
                <Text className="text-[11px] text-label">{item.description}</Text>
              </View>
            ))}
          </View>

          <View className="mt-4 flex-row gap-3">
            <Pressable
              onPress={onDismiss}
              disabled={busy}
              hitSlop={8}
              className="flex-1 items-center justify-center rounded-xl bg-background py-3">
              <Text className="text-sm font-semibold text-black">Not Now</Text>
            </Pressable>

            {permanentlyDenied ? (
              <Pressable
                onPress={onOpenSettings}
                hitSlop={8}
                className="flex-1 items-center justify-center rounded-xl bg-primary py-3">
                <Text className="text-sm font-semibold text-white">Open Settings</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={onAllow}
                disabled={busy}
                hitSlop={8}
                className={`flex-1 items-center justify-center rounded-xl py-3 ${
                  busy ? 'bg-label' : 'bg-primary'
                }`}>
                <Text className="text-sm font-semibold text-white">
                  {busy ? 'Opening...' : 'Allow'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}
