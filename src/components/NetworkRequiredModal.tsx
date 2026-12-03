import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { themeColors } from '../../shared/theme';

interface NetworkRequiredModalProps {
  visible: boolean;
  pendingStart?: boolean;
  onOpenWifi: () => void;
  onOpenHotspot: () => void;
  onRecheck: () => void;
  onDismiss: () => void;
}

function WifiOffIcon() {
  return (
    <Svg width={28} height={28} viewBox="0 0 24 24" fill="none">
      <Path
        d="M1 9l2 2c4.97-4.97 13.03-4.97 18 0l2-2C16.93 2.93 7.08 2.93 1 9zm8 8l3 3 3-3a4.237 4.237 0 00-6 0zm-4-4l2 2a7.074 7.074 0 0110 0l2-2C15.14 9.14 8.87 9.14 5 13z"
        fill={themeColors.primary}
      />
    </Svg>
  );
}

export function NetworkRequiredModal({
  visible,
  pendingStart = false,
  onOpenWifi,
  onOpenHotspot,
  onRecheck,
  onDismiss,
}: NetworkRequiredModalProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      <View
        className="flex-1 items-center justify-center px-5"
        style={{ backgroundColor: 'rgba(0,0,0,0.52)' }}>
        <View
          className="w-full max-w-[380px] rounded-2xl bg-white p-5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <View className="flex-row items-center gap-3">
            <View className="h-12 w-12 items-center justify-center rounded-2xl bg-background">
              <WifiOffIcon />
            </View>
            <View className="flex-1">
              <Text className="text-base font-bold text-black">
                Wi-Fi or Hotspot Required
              </Text>
              <Text className="mt-0.5 text-xs text-label">
                {pendingStart
                  ? 'Server cannot start offline — no device can connect.'
                  : 'Connect to Wi-Fi or turn on Mobile Hotspot to share.'}
              </Text>
            </View>
          </View>

          <Text className="mt-3 text-xs leading-5 text-label">
            Turn on Wi-Fi (same network as your PC/phone) or enable Mobile Hotspot so RSync gets a
            local IP address for other devices to connect.
          </Text>

          <View className="mt-4 gap-2.5">
            <Pressable
              onPress={onOpenWifi}
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
              className="items-center rounded-xl bg-primary py-3">
              <Text className="text-xs font-bold text-white">Turn On / Connect Wi-Fi</Text>
            </Pressable>

            <Pressable
              onPress={onOpenHotspot}
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
              className="items-center rounded-xl bg-background py-3">
              <Text className="text-xs font-bold text-primary">Turn On Mobile Hotspot</Text>
            </Pressable>
          </View>

          <View className="mt-3 flex-row items-center justify-between gap-2 pt-1">
            <Pressable onPress={onRecheck} hitSlop={8} className="py-1.5">
              <Text className="text-xs font-semibold text-primary">I&apos;m Connected · Retry</Text>
            </Pressable>
            <Pressable onPress={onDismiss} hitSlop={8} className="py-1.5">
              <Text className="text-xs font-semibold text-label">Later</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
