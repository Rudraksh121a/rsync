import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import type { ConnectionSnapshot } from '../../services/connection';
import { themeColors } from '../../shared/theme';
import { QrCodeBox } from './QrCodeBox';

interface ConnectionDropdownProps {
  deviceName: string;
  conn: ConnectionSnapshot;
  networkReady?: boolean;
  busy?: boolean;
  expandTrigger?: number;
  collapseTrigger?: number;
  onToggleServer: () => void;
  onSelectInterface: (address: string) => void;
  onOpenScanner?: () => void;
}

function QrMiniIcon({ color }: { color: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
      <Rect x={3} y={3} width={7} height={7} rx={1.2} stroke={color} strokeWidth={2} />
      <Rect x={14} y={3} width={7} height={7} rx={1.2} stroke={color} strokeWidth={2} />
      <Rect x={3} y={14} width={7} height={7} rx={1.2} stroke={color} strokeWidth={2} />
      <Path
        d="M14 14h3v3h-3zM19 14h2v2M14 19h2v2M19 19h2v2"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
      />
    </Svg>
  );
}

function QrScanIcon({ color }: { color: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M4 12h16"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ConnectionDropdown({
  deviceName,
  conn,
  networkReady = true,
  busy = false,
  expandTrigger = 0,
  collapseTrigger = 0,
  onToggleServer,
  onSelectInterface,
  onOpenScanner,
}: ConnectionDropdownProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (expandTrigger > 0) {
      setExpanded(true);
    }
  }, [expandTrigger]);

  useEffect(() => {
    if (collapseTrigger > 0) {
      setExpanded(false);
    }
  }, [collapseTrigger]);

  const isStarting = conn.state === 'starting';
  const isRunning = conn.state === 'running' || conn.state === 'waiting_network';
  const isEmulator = Boolean(conn.primaryAddress?.startsWith('10.0.2.'));
  const displayUrl = conn.lanUrl ?? (isEmulator ? conn.localUrl : null);

  const handleCopy = async (url: string) => {
    await Clipboard.setStringAsync(url);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  return (
    <View
      className="mx-3 mt-2.5 rounded-2xl bg-white px-3.5 py-2.5"
      style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
      {/* Slim docked status & quick-control header */}
      <View className="flex-row items-center justify-between gap-2">
        <Pressable
          onPress={() => setExpanded((prev) => !prev)}
          className="flex-1 flex-row items-center gap-2.5 py-0.5">
          <View
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: isRunning ? '#2E7D32' : '#757575' }}
          />
          <View className="flex-1">
            <Text className="text-sm font-bold text-black" numberOfLines={1}>
              {isRunning
                ? displayUrl ?? 'Connect Wi-Fi or Hotspot'
                : 'Sharing Offline'}
            </Text>
            <Text className="text-[11px] text-label" numberOfLines={1}>
              {isRunning
                ? `${conn.connectedClients} connected · ${conn.pin ? `PIN ${conn.pin}` : 'Open'}`
                : !networkReady
                  ? 'No Wi-Fi or Hotspot · Connect network to share'
                  : `${deviceName} · Tap Start to share via IP & QR`}
            </Text>
          </View>
          <View className="flex-row items-center gap-1 rounded-lg bg-background px-2 py-1">
            <QrMiniIcon color={themeColors.primary} />
            <Text className="text-[10px] font-bold text-primary">
              {expanded ? '▲' : '▼'}
            </Text>
          </View>
        </Pressable>

        {onOpenScanner ? (
          <Pressable
            onPress={onOpenScanner}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Scan QR code to connect"
            style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
            className="min-h-[38px] flex-row items-center justify-center gap-1 rounded-xl bg-background px-2.5 py-2">
            <QrScanIcon color={themeColors.primary} />
            <Text className="text-[11px] font-bold text-primary">Scan</Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={onToggleServer}
          disabled={busy || isStarting}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={isRunning ? 'Stop sharing server' : 'Start sharing server'}
          style={({ pressed }) => ({ opacity: busy || isStarting ? 0.65 : pressed ? 0.8 : 1 })}
          className={`min-h-[38px] min-w-[74px] items-center justify-center rounded-xl px-4 py-2 ${
            isRunning ? 'bg-black' : 'bg-primary'
          }`}>
          <Text className="text-xs font-bold text-white">
            {isStarting ? 'Starting...' : busy ? (isRunning ? 'Stopping...' : 'Starting...') : isRunning ? 'Stop' : 'Start'}
          </Text>
        </Pressable>
      </View>

      {conn.error ? (
        <View className="mt-2 rounded-xl bg-background px-3 py-2">
          <Text className="text-xs font-semibold text-black">{conn.error}</Text>
        </View>
      ) : null}

      {/* Collapsible QR, Network Interface & Web URLs drawer */}
      {expanded ? (
        <ScrollView
          className="mt-2.5 max-h-[420px] border-t border-background pt-3"
          contentContainerStyle={{ gap: 10 }}
          nestedScrollEnabled>
          {conn.interfaces.length > 0 ? (
            <View>
              <Text className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-label">
                Network Interface
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {conn.interfaces.map((iface) => {
                  const isSelected = iface.address === conn.primaryAddress;
                  return (
                    <Pressable
                      key={`${iface.name}-${iface.address}`}
                      onPress={() => onSelectInterface(iface.address)}
                      className={`rounded-lg px-2.5 py-1.5 ${
                        isSelected ? 'bg-primary' : 'bg-background'
                      }`}>
                      <Text
                        className={`text-xs font-semibold ${
                          isSelected ? 'text-white' : 'text-black'
                        }`}>
                        {iface.kind.toUpperCase()} · {iface.address}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {isRunning && displayUrl ? (
            <>
              <View className="items-center">
                <QrCodeBox value={conn.qrUrl ?? displayUrl} size={140} />
              </View>

              <View className="gap-1.5">
                <Text className="text-[10px] font-bold uppercase tracking-wider text-label">
                  Open on Web Browser
                </Text>

                <View className="flex-row items-center justify-between rounded-xl bg-background px-3 py-2">
                  <View className="flex-1 pr-2">
                    <Text className="text-xs font-bold text-black" selectable>
                      {displayUrl}
                    </Text>
                    <Text className="text-[10px] text-label">
                      {isEmulator ? 'Emulator local address' : 'Same Wi-Fi / Mobile Hotspot'}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => void handleCopy(displayUrl)}
                    className="rounded-lg bg-primary px-3 py-1.5">
                    <Text className="text-xs font-semibold text-white">
                      {copied ? 'Copied' : 'Copy'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              {conn.pin ? (
                <View className="flex-row items-center justify-between rounded-xl bg-background px-3 py-2">
                  <View>
                    <Text className="text-[10px] font-medium text-label">Pairing PIN</Text>
                    <Text className="text-base font-bold tracking-widest text-primary">
                      {conn.pin}
                    </Text>
                  </View>
                  <View className="rounded-full bg-white px-2.5 py-1">
                    <Text className="text-[10px] font-bold text-primary">PIN PROTECTED</Text>
                  </View>
                </View>
              ) : null}
            </>
          ) : isRunning ? (
            <View className="rounded-xl bg-background px-3 py-3">
              <Text className="text-center text-xs text-label">
                Turn on Mobile Hotspot or connect to Wi-Fi to get your sharing IP address.
              </Text>
            </View>
          ) : (
            <View className="rounded-xl bg-background px-3 py-3">
              <Text className="text-center text-xs text-label">
                Tap Start above to get your sharing IP address and QR code.
              </Text>
            </View>
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}
