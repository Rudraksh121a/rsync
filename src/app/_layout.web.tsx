import { Slot } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import React, { useEffect } from 'react';
import { View } from 'react-native';
import { themeColors } from '../../shared/theme';
import '@/global.css';

SplashScreen.preventAutoHideAsync();

export default function WebLayout() {
  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: themeColors.background }}>
      <Slot />
    </View>
  );
}
