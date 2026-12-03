import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { themeColors } from '../../shared/theme';

interface WelcomeGuideModalProps {
  visible: boolean;
  onDismiss: () => void;
}

function HeroEmblem() {
  return (
    <Svg width={40} height={40} viewBox="0 0 100 100" fill="none">
      <Circle
        cx={50}
        cy={50}
        r={46}
        fill="rgba(255,255,255,0.14)"
        stroke="rgba(255,255,255,0.35)"
        strokeWidth={3}
      />
      <Path
        d="M28 40h38l-9-9M72 60H34l9 9"
        stroke="#FFFFFF"
        strokeWidth={7}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={50} cy={50} r={4} fill="#DEE4E7" />
    </Svg>
  );
}

function SimpleShareDiagram() {
  return (
    <Svg width="100%" height={72} viewBox="0 0 320 72" fill="none">
      <Rect x={20} y={8} width={38} height={56} rx={7} fill="#37474F" />
      <Rect x={25} y={14} width={28} height={42} rx={3} fill="#FFFFFF" />
      <Path
        d="M74 29h172m-10-7l10 7-10 7"
        stroke="#37474F"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M246 45H74m10-7l-10 7 10 7"
        stroke="#757575"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={160} cy={37} r={13} fill="#DEE4E7" stroke="#37474F" strokeWidth={2} />
      <Circle cx={160} cy={37} r={4} fill="#37474F" />
      <Rect x={254} y={12} width={48} height={48} rx={7} fill="#37474F" />
      <Rect x={259} y={22} width={38} height={32} rx={3} fill="#DEE4E7" />
      <Circle cx={265} cy={17} r={2} fill="#FFFFFF" />
      <Circle cx={272} cy={17} r={2} fill="#DEE4E7" />
    </Svg>
  );
}

export function WelcomeGuideModal({ visible, onDismiss }: WelcomeGuideModalProps) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onDismiss}>
      <View className="flex-1 bg-background">
        <View className="flex-row items-center justify-between bg-primary px-5 pt-12 pb-5">
          <View className="flex-row items-center gap-3">
            <HeroEmblem />
            <View>
              <Text className="text-xl font-bold text-white">Welcome to RSync</Text>
              <Text className="mt-0.5 text-xs text-white opacity-85">
                Quick 3-step local file & chat sharing
              </Text>
            </View>
          </View>
          <Pressable
            onPress={onDismiss}
            className="rounded-xl px-3 py-1.5"
            style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}>
            <Text className="text-xs font-bold text-white">Close</Text>
          </Pressable>
        </View>

        <ScrollView
          className="flex-1"
          contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
          <View
            className="rounded-2xl bg-white p-4"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <Text className="text-sm font-bold text-black">How to Share</Text>

            <View className="my-3 rounded-xl bg-background px-2 py-2">
              <SimpleShareDiagram />
            </View>

            <View className="gap-2.5">
              <Text className="text-xs leading-5 text-black">
                <Text className="font-bold text-primary">1. </Text>
                Connect both devices to the same <Text className="font-bold">Wi-Fi</Text> or{' '}
                <Text className="font-bold">Mobile Hotspot</Text>.
              </Text>
              <Text className="text-xs leading-5 text-black">
                <Text className="font-bold text-primary">2. </Text>
                Tap <Text className="font-bold">Start</Text> on the Share tab to start the server
                and see your <Text className="font-bold">IP URL</Text> &{' '}
                <Text className="font-bold">QR code</Text>.
              </Text>
              <Text className="text-xs leading-5 text-black">
                <Text className="font-bold text-primary">3. </Text>
                Open that URL in any browser on the other phone or PC — or tap{' '}
                <Text className="font-bold">Scan</Text> inside another RSync app to connect
                directly.
              </Text>
            </View>
          </View>

          <View
            className="rounded-2xl bg-white px-4 py-3"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <Text className="text-xs leading-4 text-label">
              Tip: Tap <Text className="font-bold text-black">+</Text> to send files, or tap{' '}
              <Text className="font-bold text-black">Save</Text> on received files to keep them in{' '}
              <Text className="font-bold text-black">Downloads/RSync</Text>.
            </Text>
          </View>
        </ScrollView>

        <View
          className="bg-white px-4 py-3.5"
          style={{ borderTopWidth: 1, borderTopColor: '#CFD6DA' }}>
          <Pressable
            onPress={onDismiss}
            className="items-center rounded-2xl bg-primary py-3.5"
            style={{ backgroundColor: themeColors.primary }}>
            <Text className="text-sm font-bold text-white">Got It</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
