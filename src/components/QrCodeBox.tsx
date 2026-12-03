import QRCode from 'qrcode';
import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { themeColors } from '../../shared/theme';

interface QrCodeBoxProps {
  value: string;
  size?: number;
}

export function QrCodeBox({ value, size = 188 }: QrCodeBoxProps) {
  const pathData = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    const quiet = 2;
    const totalModules = count + quiet * 2;
    const cell = size / totalModules;

    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (data[row * count + col]) {
          const x = ((col + quiet) * cell).toFixed(2);
          const y = ((row + quiet) * cell).toFixed(2);
          const w = cell.toFixed(2);
          d += `M${x} ${y}h${w}v${w}h-${w}z`;
        }
      }
    }
    return d;
  }, [value, size]);

  return (
    <View
      className="items-center justify-center rounded-2xl bg-white p-4"
      style={{
        borderWidth: 1,
        borderColor: '#CFD6DA',
      }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill={themeColors.white} />
        <Path d={pathData} fill={themeColors.black} />
      </Svg>
      <Text className="mt-2 text-xs text-label">Scan with RSync app, PC, or browser</Text>
    </View>
  );
}
