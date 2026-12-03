import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { themeColors } from '../../shared/theme';

interface QrScannerModalProps {
  visible: boolean;
  connecting?: boolean;
  error?: string | null;
  onScanValue: (rawValue: string) => Promise<void> | void;
  onClose: () => void;
}

function TorchIcon({ color }: { color: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path
        d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function QrScannerModal({
  visible,
  connecting = false,
  error = null,
  onScanValue,
  onClose,
}: QrScannerModalProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [scanLocked, setScanLocked] = useState(false);
  const scanLockRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      setTorch(false);
      setLocalError(null);
      setScanLocked(false);
      scanLockRef.current = false;
      return;
    }
    setLocalError(null);
    setScanLocked(false);
    scanLockRef.current = false;
    if (Platform.OS !== 'web' && permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [visible, permission, requestPermission]);

  const submitValue = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setLocalError(null);
    try {
      await onScanValue(trimmed);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to connect to host');
    }
  };

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (scanLockRef.current || connecting) return;
    const raw = result.data?.trim();
    if (!raw) return;
    scanLockRef.current = true;
    setScanLocked(true);
    void submitValue(raw);
  };

  const handleScanAgain = () => {
    scanLockRef.current = false;
    setScanLocked(false);
    setLocalError(null);
  };

  const activeError = localError ?? error;
  const cameraGranted = Boolean(permission?.granted);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-black">
        {/* Top bar */}
        <View className="flex-row items-center justify-between bg-primary px-4 pt-12 pb-3.5">
          <View className="flex-1 pr-2">
            <Text className="text-base font-bold text-white">Scan RSync QR Code</Text>
            <Text className="text-[11px] text-white opacity-80" numberOfLines={1}>
              Point at the QR code on another device to connect directly
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            {cameraGranted ? (
              <Pressable
                onPress={() => setTorch((t) => !t)}
                accessibilityLabel="Toggle flashlight"
                className="flex-row items-center gap-1 rounded-xl px-3 py-1.5"
                style={{
                  backgroundColor: torch ? themeColors.white : 'rgba(255,255,255,0.16)',
                }}>
                <TorchIcon color={torch ? themeColors.primary : themeColors.white} />
                <Text
                  className={`text-xs font-bold ${
                    torch ? 'text-primary' : 'text-white'
                  }`}>
                  {torch ? 'On' : 'Flash'}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={onClose}
              className="rounded-xl px-3 py-1.5"
              style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}>
              <Text className="text-xs font-bold text-white">Close</Text>
            </Pressable>
          </View>
        </View>

        {/* Camera viewport */}
        <View className="flex-1 items-center justify-center bg-black">
          {cameraGranted ? (
            <View className="h-full w-full">
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                enableTorch={torch}
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={scanLocked ? undefined : handleBarcodeScanned}
              />

              {/* Viewfinder framing guide */}
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center">
                <View
                  className="h-60 w-60 rounded-3xl"
                  style={{
                    borderWidth: 2.5,
                    borderColor: activeError ? '#EF5350' : '#FFFFFF',
                    backgroundColor: 'transparent',
                  }}
                />
                <Text className="mt-4 rounded-full bg-black/65 px-3.5 py-1.5 text-xs font-semibold text-white">
                  {connecting
                    ? 'Connecting to host...'
                    : scanLocked
                      ? 'QR detected'
                      : 'Align RSync QR code inside the frame'}
                </Text>
              </View>

              {connecting ? (
                <View className="absolute inset-0 items-center justify-center bg-black/60">
                  <ActivityIndicator size="large" color="#FFFFFF" />
                  <Text className="mt-3 text-sm font-bold text-white">
                    Connecting directly...
                  </Text>
                </View>
              ) : null}
            </View>
          ) : (
            <View className="mx-6 items-center rounded-2xl bg-white p-5">
              <Text className="text-base font-bold text-black">Camera Permission Needed</Text>
              <Text className="mt-1.5 text-center text-xs leading-5 text-label">
                Allow camera access to scan the RSync QR code from another phone or PC, or enter
                the connection URL below.
              </Text>
              {permission && !permission.canAskAgain ? (
                <Pressable
                  onPress={() => void Linking.openSettings()}
                  className="mt-4 rounded-xl bg-primary px-5 py-2.5">
                  <Text className="text-xs font-bold text-white">Open Settings</Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => void requestPermission()}
                  className="mt-4 rounded-xl bg-primary px-5 py-2.5">
                  <Text className="text-xs font-bold text-white">Allow Camera</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>

        {/* Error banner + retry + manual URL fallback */}
        <View
          className="bg-white px-4 pt-3 pb-6"
          style={{ borderTopWidth: 1, borderTopColor: '#CFD6DA' }}>
          {activeError ? (
            <View className="mb-3 flex-row items-center justify-between gap-2 rounded-xl bg-background px-3 py-2.5">
              <Text className="flex-1 text-xs font-semibold text-black">{activeError}</Text>
              {scanLocked ? (
                <Pressable
                  onPress={handleScanAgain}
                  className="rounded-lg bg-primary px-3 py-1.5">
                  <Text className="text-xs font-semibold text-white">Scan Again</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <Text className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-label">
            Or Enter Host URL / IP
          </Text>
          <View className="flex-row items-center gap-2">
            <TextInput
              value={manualInput}
              onChangeText={setManualInput}
              placeholder="http://192.168.1.42:8080"
              placeholderTextColor={themeColors.label}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={() => void submitValue(manualInput)}
              className="flex-1 rounded-xl bg-background px-3.5 py-2.5 text-xs font-semibold text-black"
            />
            <Pressable
              onPress={() => void submitValue(manualInput)}
              disabled={connecting || !manualInput.trim()}
              className={`rounded-xl px-4 py-2.5 ${
                connecting || !manualInput.trim() ? 'bg-label opacity-50' : 'bg-primary'
              }`}>
              <Text className="text-xs font-bold text-white">
                {connecting ? '...' : 'Connect'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
