import * as DocumentPicker from 'expo-document-picker';
import React from 'react';
import { Platform, Pressable, Text } from 'react-native';
import type { LocalFileToShare } from '../../services/ports/localServerPort';

interface FilePickerProps {
  onFilesPicked?: (files: LocalFileToShare[]) => void;
  onWebFilesPicked?: (files: File[]) => void;
  label?: string;
  disabled?: boolean;
  directory?: boolean;
  multiple?: boolean;
  mimeTypes?: string | string[];
  variant?: 'primary' | 'secondary';
}

export function FilePicker({
  onFilesPicked,
  onWebFilesPicked,
  label = 'Add Files to Share',
  disabled = false,
  directory = false,
  multiple = true,
  mimeTypes = '*/*',
  variant = 'primary',
}: FilePickerProps) {
  const handlePress = async () => {
    if (disabled) return;

    if (Platform.OS === 'web') {
      const input = document.createElement('input') as HTMLInputElement & {
        webkitdirectory?: boolean;
      };
      input.type = 'file';
      input.multiple = multiple;
      if (typeof mimeTypes === 'string' && mimeTypes !== '*/*') {
        input.accept = mimeTypes;
      } else if (Array.isArray(mimeTypes) && mimeTypes.length > 0) {
        input.accept = mimeTypes.join(',');
      }
      if (directory) {
        input.webkitdirectory = true;
        input.multiple = true;
      }
      input.onchange = () => {
        const picked = Array.from(input.files ?? []);
        if (picked.length > 0) {
          onWebFilesPicked?.(picked);
        }
      };
      input.click();
      return;
    }

    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple,
        copyToCacheDirectory: false,
        type: mimeTypes,
      });

      if (result.canceled || !result.assets.length) return;

      const mapped: LocalFileToShare[] = result.assets.map((asset, idx) => ({
        id: `${Date.now()}-${idx}-${asset.name}`,
        name: asset.name,
        uri: asset.uri,
        size: asset.size ?? 0,
        mimeType: asset.mimeType ?? 'application/octet-stream',
      }));
      onFilesPicked?.(mapped);
    } catch {
      // Ignore canceled or unavailable document picker calls cleanly
    }
  };

  const bgClass = disabled
    ? 'bg-label opacity-50'
    : variant === 'secondary'
      ? 'bg-background'
      : 'bg-primary';
  const textClass = variant === 'secondary' && !disabled ? 'text-primary' : 'text-white';

  return (
    <Pressable
      disabled={disabled}
      onPress={handlePress}
      hitSlop={6}
      style={({ pressed }) => (!disabled && pressed ? { opacity: 0.8 } : undefined)}
      className={`items-center justify-center rounded-xl px-4 py-2.5 ${bgClass}`}>
      <Text className={`text-xs font-semibold ${textClass}`}>{label}</Text>
    </Pressable>
  );
}
