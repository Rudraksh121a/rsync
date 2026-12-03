import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import type { PendingApprovalBatch } from '../../services/ports/localServerPort';
import { formatBytes } from '../../services/security';

interface ApprovalModalProps {
  batch: PendingApprovalBatch | null;
  onApprove: (batchId: string) => void;
  onReject: (batchId: string) => void;
}

export function ApprovalModal({ batch, onApprove, onReject }: ApprovalModalProps) {
  if (!batch) return null;

  const totalBytes = batch.files.reduce((sum, f) => sum + f.size, 0);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onReject(batch.batchId)}>
      <View
        className="flex-1 items-center justify-center px-5"
        style={{ backgroundColor: 'rgba(34, 34, 34, 0.55)' }}>
        <View
          className="w-full max-w-md rounded-2xl bg-white p-5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-lg font-bold text-black">Incoming Transfer Request</Text>
          <Text className="mt-1 text-xs text-label">
            Allow {batch.peerName} to send {batch.files.length} file(s) ({formatBytes(totalBytes)})?
          </Text>

          <View className="mt-3 gap-1.5 rounded-xl bg-background p-3">
            {batch.files.slice(0, 5).map((f, idx) => (
              <View key={`${f.name}-${idx}`} className="flex-row justify-between">
                <Text className="flex-1 pr-2 text-xs font-medium text-black" numberOfLines={1}>
                  {f.name}
                </Text>
                <Text className="text-xs text-label">{formatBytes(f.size)}</Text>
              </View>
            ))}
          </View>

          <View className="mt-4 flex-row gap-3">
            <Pressable
              onPress={() => onReject(batch.batchId)}
              className="flex-1 items-center rounded-xl bg-background py-3">
              <Text className="text-sm font-semibold text-black">Reject</Text>
            </Pressable>
            <Pressable
              onPress={() => onApprove(batch.batchId)}
              className="flex-1 items-center rounded-xl bg-primary py-3">
              <Text className="text-sm font-semibold text-white">Allow</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
