import { Image } from 'expo-image';
import React from 'react';
import { Linking, Modal, Platform, Pressable, Text, View } from 'react-native';
import type { MediaCategory } from '../../services/chatTimeline';
import { formatBytes } from '../../services/security';

export interface PreviewTarget {
  title: string;
  size: number;
  mimeType: string;
  category: MediaCategory;
  uri: string;
  saveUri?: string;
  entryId?: string;
}

interface MediaPreviewModalProps {
  target: PreviewTarget | null;
  onClose: () => void;
  onSave?: (target: PreviewTarget) => void;
  onOpenExternal?: (target: PreviewTarget) => void;
}

export function MediaPreviewModal({
  target,
  onClose,
  onSave,
  onOpenExternal,
}: MediaPreviewModalProps) {
  if (!target) return null;

  const isWeb = Platform.OS === 'web';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View
        className="flex-1 items-center justify-center p-4"
        style={{ backgroundColor: 'rgba(18, 24, 28, 0.86)' }}>
        <View
          className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white"
          style={{ borderWidth: 1, borderColor: '#CFD6DA', maxHeight: '90%' }}>
          {/* Header */}
          <View
            className="flex-row items-center justify-between gap-3 bg-primary px-4 py-3">
            <View className="flex-1">
              <Text className="text-sm font-bold text-white" numberOfLines={1}>
                {target.title}
              </Text>
              <Text className="mt-0.5 text-[11px] text-white opacity-80">
                {target.category} · {formatBytes(target.size)}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              className="rounded-lg bg-white px-3 py-1.5">
              <Text className="text-xs font-bold text-primary">Close</Text>
            </Pressable>
          </View>

          {/* Body */}
          <View className="items-center justify-center bg-background p-4" style={{ minHeight: 260 }}>
            {target.category === 'IMG' ? (
              isWeb ? (
                <img
                  src={target.uri}
                  alt={target.title}
                  style={{
                    maxWidth: '100%',
                    maxHeight: '62vh',
                    borderRadius: 12,
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <Image
                  source={{ uri: target.uri }}
                  style={{ width: '100%', height: 340, borderRadius: 12 }}
                  contentFit="contain"
                />
              )
            ) : target.category === 'VID' && isWeb ? (
              <video
                src={target.uri}
                controls
                autoPlay
                playsInline
                style={{
                  width: '100%',
                  maxHeight: '62vh',
                  borderRadius: 12,
                  backgroundColor: '#000',
                }}
              />
            ) : (
              <View className="items-center gap-2 py-8">
                <View className="h-14 w-14 items-center justify-center rounded-2xl bg-white">
                  <Text className="text-sm font-bold text-primary">{target.category}</Text>
                </View>
                <Text className="text-center text-sm font-bold text-black">
                  {target.title}
                </Text>
                <Text className="text-center text-xs text-label">
                  {isWeb
                    ? 'Open inline in browser tab or save directly to your device.'
                    : 'Open directly in your phone video player or document viewer.'}
                </Text>
              </View>
            )}
          </View>

          {/* Footer actions */}
          <View
            className="flex-row items-center justify-end gap-2 bg-white px-4 py-3"
            style={{ borderTopWidth: 1, borderTopColor: '#CFD6DA' }}>
            {isWeb && target.category !== 'IMG' && target.category !== 'VID' ? (
              <Pressable
                onPress={() => void Linking.openURL(target.uri)}
                className="rounded-xl bg-background px-4 py-2.5">
                <Text className="text-xs font-semibold text-primary">Open in Tab</Text>
              </Pressable>
            ) : null}

            {!isWeb && onOpenExternal ? (
              <Pressable
                onPress={() => onOpenExternal(target)}
                className="rounded-xl bg-background px-4 py-2.5">
                <Text className="text-xs font-semibold text-primary">
                  {target.category === 'VID' ? 'Play Video' : 'Open with App'}
                </Text>
              </Pressable>
            ) : null}

            {onSave ? (
              <Pressable
                onPress={() => onSave(target)}
                className="rounded-xl bg-primary px-4 py-2.5">
                <Text className="text-xs font-semibold text-white">Save to Downloads</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}
