import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import type { ConnectedDeviceInfo } from '../../shared/protocol';

interface WebAccessPromptModalProps {
  device: ConnectedDeviceInfo | null;
  busy?: boolean;
  onAllow: (device: ConnectedDeviceInfo) => void;
  onDeny: (device: ConnectedDeviceInfo) => void;
}

export function WebAccessPromptModal({
  device,
  busy = false,
  onAllow,
  onDeny,
}: WebAccessPromptModalProps) {
  if (!device) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDeny(device)}>
      <View
        className="flex-1 items-center justify-center px-5"
        style={{ backgroundColor: 'rgba(18, 24, 28, 0.58)' }}>
        <View
          className="w-full max-w-md rounded-2xl bg-white p-5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <View className="flex-row items-center gap-2">
            <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#2E7D32' }} />
            <Text className="text-lg font-bold text-black">Allow Web Access?</Text>
          </View>

          <Text className="mt-1.5 text-xs leading-5 text-label">
            <Text className="font-bold text-black">{device.label}</Text> ({device.ip}) just opened
            your RSync web link. Allow them to connect and share files without typing the PIN?
          </Text>

          <View className="mt-4 flex-row gap-3">
            <Pressable
              disabled={busy}
              onPress={() => onDeny(device)}
              className="flex-1 items-center rounded-xl bg-background py-3">
              <Text className="text-sm font-semibold text-black">Keep Locked</Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={() => onAllow(device)}
              style={{ opacity: busy ? 0.65 : 1 }}
              className="flex-1 items-center rounded-xl bg-primary py-3">
              <Text className="text-sm font-semibold text-white">
                {busy ? 'Allowing...' : 'Allow Access'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
