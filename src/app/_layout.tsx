import * as Device from 'expo-device';
import { Tabs } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useState } from 'react';
import type { ColorValue } from 'react-native';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import { getRDropRuntime } from '../../services/rdropRuntime';
import { themeColors } from '../../shared/theme';
import { WelcomeGuideModal } from '@/components/WelcomeGuideModal';
import '@/global.css';

SplashScreen.preventAutoHideAsync();

function TabIcon({ d, color }: { d: string; color: ColorValue }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path d={d} stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function InfoCircleIcon({ color }: { color: string }) {
  return (
    <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
      <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2} />
      <Path d="M12 16v-4M12 8h.01" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
    </Svg>
  );
}

function AndroidTabs() {
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 10);
  const deviceName = Device.modelName ?? Device.deviceName ?? 'Android Device';
  const runtime = useMemo(() => getRDropRuntime(deviceName), [deviceName]);
  const [conn, setConn] = useState(() => runtime.connection.getSnapshot());
  const [remote, setRemote] = useState(() => runtime.remoteSession.getState());
  const [guideOpen, setGuideOpen] = useState(true);

  useEffect(() => {
    const unsubConn = runtime.connection.subscribe(setConn);
    const unsubRemote = runtime.remoteSession.subscribe(setRemote);
    return () => {
      unsubConn();
      unsubRemote();
    };
  }, [runtime]);

  const handleDismissGuide = () => {
    setGuideOpen(false);
  };

  const isRunning = conn.state === 'running' || conn.state === 'waiting_network';
  const isRemoteConnected = remote.status === 'connected';
  const pendingAccessCount = conn.connectedDevices.filter((d) => !d.trusted).length;

  return (
    <>
      <WelcomeGuideModal visible={guideOpen} onDismiss={handleDismissGuide} />
      <Tabs
        screenOptions={{
          headerStyle: { backgroundColor: themeColors.primary },
          headerTintColor: themeColors.white,
          headerTitleStyle: { fontWeight: '700', fontSize: 18 },
          headerShadowVisible: false,
          headerRight: () => (
            <Pressable
              onPress={() => setGuideOpen(true)}
              accessibilityLabel="Open RSync How-to Guide and Status"
              className="mr-3 flex-row items-center gap-2 rounded-full px-3 py-1.5"
              style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}>
              <View
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: isRunning || isRemoteConnected ? '#66BB6A' : '#CFD8DC' }}
              />
              <Text className="text-[11px] font-semibold text-white">
                {isRemoteConnected
                  ? 'Connected'
                  : isRunning
                    ? conn.connectedClients > 0
                      ? `Live · ${conn.connectedClients} online`
                      : 'Live'
                    : 'Offline'}
              </Text>
              <View
                className="h-3.5"
                style={{ width: 1, backgroundColor: 'rgba(255,255,255,0.3)' }}
              />
              <InfoCircleIcon color={themeColors.white} />
              <Text className="text-[11px] font-bold text-white">Guide</Text>
            </Pressable>
          ),
          tabBarHideOnKeyboard: true,
          tabBarActiveTintColor: themeColors.primary,
          tabBarInactiveTintColor: themeColors.label,
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
          tabBarStyle: {
            backgroundColor: themeColors.white,
            borderTopColor: '#CFD6DA',
            borderTopWidth: 1,
            height: 58 + bottomInset,
            paddingTop: 6,
            paddingBottom: bottomInset,
          },
          sceneStyle: { backgroundColor: themeColors.background },
        }}>
        <Tabs.Screen
          name="index"
          options={{
            title: 'RSync',
            tabBarLabel: 'Share',
            tabBarIcon: ({ color }) => (
              <TabIcon
                color={color}
                d="M12 3v12m0-12l-4 4m4-4l4 4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"
              />
            ),
          }}
        />
        <Tabs.Screen
          name="nearby"
          options={{
            title: 'Connected Devices',
            tabBarLabel: 'Devices',
            tabBarBadge: pendingAccessCount > 0 ? pendingAccessCount : undefined,
            tabBarBadgeStyle: {
              backgroundColor: '#D84315',
              color: themeColors.white,
              fontSize: 10,
              fontWeight: '700',
            },
            tabBarIcon: ({ color }) => (
              <TabIcon
                color={color}
                d="M12 20h.01M8.5 16.5a5 5 0 017 0M5 13a10 10 0 0114 0M1.5 9.5a15 15 0 0121 0"
              />
            ),
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: 'Settings',
            tabBarLabel: 'Settings',
            tabBarIcon: ({ color }) => (
              <TabIcon
                color={color}
                d="M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"
              />
            ),
          }}
        />
      </Tabs>
    </>
  );
}

export default function AndroidLayout() {
  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <AndroidTabs />
    </SafeAreaProvider>
  );
}
