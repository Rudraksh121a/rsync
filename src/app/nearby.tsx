import * as Device from 'expo-device';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { getRDropRuntime } from '../../services/rdropRuntime';
import { QrScannerModal } from '@/components/QrScannerModal';

interface SubnetDevice {
  ip: string;
  name: string;
}

export default function ConnectedDevicesScreen() {
  const router = useRouter();
  const deviceName = Device.modelName ?? Device.deviceName ?? 'Android Device';
  const runtime = useMemo(() => getRDropRuntime(deviceName), [deviceName]);

  const [conn, setConn] = useState(() => runtime.connection.getSnapshot());
  const [subnetDevices, setSubnetDevices] = useState<SubnetDevice[]>([]);
  const [scanningNet, setScanningNet] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerConnecting, setScannerConnecting] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);

  const handleScanAll = useCallback(async () => {
    setScanningNet(true);
    try {
      await runtime.connection.refreshConnectedDevices();
      const neighbors = await runtime.connection.scanNetworkDevices();
      setSubnetDevices(neighbors);
    } finally {
      setScanningNet(false);
    }
  }, [runtime]);

  useEffect(() => {
    const unsubConn = runtime.connection.subscribe(setConn);
    void runtime.connection.refreshConnectedDevices();
    return () => {
      unsubConn();
    };
  }, [runtime]);

  const handleToggleTrust = async (ip: string, currentlyTrusted: boolean) => {
    await runtime.connection.setDeviceTrusted(ip, !currentlyTrusted);
  };

  const handleScanConnect = async (rawValue: string) => {
    if (scannerConnecting) return;
    setScannerConnecting(true);
    setScannerError(null);
    try {
      const isServerRunning = conn.state === 'running' || conn.state === 'waiting_network';
      if (isServerRunning) {
        await runtime.connection.stopSharing();
        await runtime.fileTransfer.endSession();
      }
      await runtime.remoteSession.connectFromQr(rawValue);
      setScannerOpen(false);
      router.navigate('/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect to host';
      setScannerError(msg);
      throw err;
    } finally {
      setScannerConnecting(false);
    }
  };

  const connectedIps = new Set(conn.connectedDevices.map((d) => d.ip));
  const filteredSubnet = subnetDevices.filter((n) => !connectedIps.has(n.ip));

  const hasWifi = conn.interfaces.some((i) => i.kind === 'wifi');
  const hasHotspot = conn.interfaces.some((i) => i.kind === 'hotspot');
  const pendingDevices = conn.connectedDevices.filter((d) => !d.trusted);
  const isolationDiag = runtime.discovery.diagnoseIsolation({
    hasWifiInterface: hasWifi,
    hasHotspotInterface: hasHotspot,
    reachable: conn.connectedDevices.length > 0,
  });

  return (
    <>
      <QrScannerModal
        visible={scannerOpen}
        connecting={scannerConnecting}
        error={scannerError}
        onScanValue={handleScanConnect}
        onClose={() => {
          setScannerOpen(false);
          setScannerError(null);
          const curr = runtime.remoteSession.getState();
          if (curr.status === 'error' && !curr.serverInfo) {
            void runtime.remoteSession.disconnect();
          }
        }}
      />
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ padding: 14, gap: 14, paddingBottom: 32 }}>
      {pendingDevices.length > 0 ? (
        <View
          className="rounded-2xl bg-white p-4"
          style={{ borderWidth: 1.5, borderColor: '#37474F' }}>
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-row items-center gap-2">
              <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#D84315' }} />
              <Text className="text-sm font-bold text-black">
                {pendingDevices.length === 1
                  ? '1 Unauthorized Device'
                  : `${pendingDevices.length} Unauthorized Devices`}
              </Text>
            </View>
            <View className="rounded-full bg-background px-2.5 py-0.5">
              <Text className="text-[10px] font-bold text-primary">VERIFY ACCESS</Text>
            </View>
          </View>
          <Text className="mt-1 text-xs leading-4 text-label">
            {pendingDevices[0].label} ({pendingDevices[0].ip}) opened the RSync web link and is not
            verified yet. Allow access to let them share without a PIN.
          </Text>
          <Pressable
            onPress={() => void handleToggleTrust(pendingDevices[0].ip, false)}
            className="mt-3 items-center rounded-xl bg-primary py-2.5">
            <Text className="text-xs font-bold text-white">
              Verify & Allow {pendingDevices[0].label}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {/* Action Header Card */}
      <View
        className="rounded-2xl bg-white p-4"
        style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
        <Text className="text-sm font-bold text-black">Hotspot & Wi-Fi Browser Access</Text>
        <Text className="mt-1 text-xs leading-4 text-label">
          Connect another phone or PC to the same Wi-Fi or Mobile Hotspot and open the QR/URL in any
          browser — no second app needed. Both sides can share files and messages, or tap Grant
          Access below to skip PIN prompts.
        </Text>

        <View className="mt-3 flex-row gap-2">
          <Pressable
            onPress={() => void handleScanAll()}
            disabled={scanningNet}
            className="flex-1 items-center rounded-xl bg-primary py-2.5">
            <Text className="text-xs font-semibold text-white">
              {scanningNet ? 'Scanning Network...' : 'Scan Wi-Fi / Hotspot'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setScannerError(null);
              setScannerOpen(true);
            }}
            className="items-center rounded-xl bg-background px-4 py-2.5">
            <Text className="text-xs font-bold text-primary">Scan QR</Text>
          </Pressable>
        </View>
      </View>

      {/* Connected Devices */}
      <View className="gap-1.5">
        <Text className="px-1 text-[11px] font-bold uppercase tracking-wider text-label">
          Connected Browsers ({conn.connectedDevices.length})
        </Text>
        <View
          className="overflow-hidden rounded-2xl bg-white"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          {conn.connectedDevices.length > 0 ? (
            conn.connectedDevices.map((dev, idx) => (
              <View
                key={dev.ip}
                className="flex-row items-center justify-between gap-3 px-4 py-3.5"
                style={
                  idx > 0 ? { borderTopWidth: 1, borderTopColor: '#E6EBEE' } : undefined
                }>
                <View className="flex-1">
                  <View className="flex-row items-center gap-2">
                    <View
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: dev.activeWs ? '#2E7D32' : '#757575' }}
                    />
                    <Text className="text-sm font-bold text-black" numberOfLines={1}>
                      {dev.label}
                    </Text>
                    {dev.trusted ? (
                      <View className="rounded-full bg-background px-2 py-0.5">
                        <Text className="text-[10px] font-bold text-primary">Trusted</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text className="mt-0.5 text-xs text-label">
                    {dev.ip} · {dev.activeWs ? 'Live session' : 'Recent client'}
                  </Text>
                  {dev.trusted ? (
                    <Text className="mt-0.5 text-[11px] text-primary">
                      Skips PIN & approval prompts
                    </Text>
                  ) : null}
                </View>

                <Pressable
                  onPress={() => void handleToggleTrust(dev.ip, dev.trusted)}
                  className={`rounded-xl px-3.5 py-2 ${
                    dev.trusted ? 'bg-background' : 'bg-primary'
                  }`}>
                  <Text
                    className={`text-xs font-semibold ${
                      dev.trusted ? 'text-black' : 'text-white'
                    }`}>
                    {dev.trusted ? 'Revoke' : 'Grant Access'}
                  </Text>
                </Pressable>
              </View>
            ))
          ) : (
            <View className="px-4 py-5">
              <Text className="text-center text-xs leading-4 text-label">
                No browsers connected yet. Tap Start on the Share tab and open the QR or URL on
                another phone or PC.
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Same Network Devices */}
      <View className="gap-1.5">
        <Text className="px-1 text-[11px] font-bold uppercase tracking-wider text-label">
          Same Wi-Fi / Hotspot ({filteredSubnet.length})
        </Text>
        <View
          className="overflow-hidden rounded-2xl bg-white"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          {filteredSubnet.length > 0 ? (
            filteredSubnet.map((dev, idx) => (
              <View
                key={dev.ip}
                className="flex-row items-center justify-between gap-3 px-4 py-3.5"
                style={
                  idx > 0 ? { borderTopWidth: 1, borderTopColor: '#E6EBEE' } : undefined
                }>
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-black" numberOfLines={1}>
                    {dev.name}
                  </Text>
                  <Text className="mt-0.5 text-xs text-label">{dev.ip}</Text>
                </View>
                <Pressable
                  onPress={() => void handleToggleTrust(dev.ip, false)}
                  className="rounded-xl bg-primary px-3.5 py-2">
                  <Text className="text-xs font-semibold text-white">Grant Access</Text>
                </Pressable>
              </View>
            ))
          ) : (
            <View className="px-4 py-5">
              <Text className="text-center text-xs leading-4 text-label">
                Tap Scan Wi-Fi / Hotspot above to detect other devices on this network.
              </Text>
            </View>
          )}
        </View>
      </View>

      {isolationDiag.likelyIsolated ? (
        <View
          className="rounded-2xl bg-white p-4"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-sm font-bold text-black">Possible Wi-Fi Client Isolation</Text>
          <Text className="mt-1 text-xs text-label">{isolationDiag.recommendation}</Text>
        </View>
      ) : (
        <Text className="pt-1 text-center text-[11px] text-label">
          {isolationDiag.recommendation}
        </Text>
      )}
      </ScrollView>
    </>
  );
}
