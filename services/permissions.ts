import { PermissionsAndroid, Platform, type Permission } from 'react-native';

export interface RequiredPermissionInfo {
  permission: Permission;
  title: string;
  description: string;
}

export interface PermissionRequestOutcome {
  allGranted: boolean;
  stillMissing: RequiredPermissionInfo[];
  permanentlyDenied: boolean;
}

export function getRequiredAndroidPermissions(): RequiredPermissionInfo[] {
  if (Platform.OS !== 'android') return [];
  const sdk = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);

  if (sdk >= 33) {
    return [
      {
        permission: 'android.permission.POST_NOTIFICATIONS' as Permission,
        title: 'Notifications',
        description: 'Keeps the local sharing server active reliably in the background',
      },
    ];
  }

  const list: RequiredPermissionInfo[] = [
    {
      permission: PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE,
      title: 'Storage Read',
      description: 'Lets you pick existing files from your device to share',
    },
  ];

  if (sdk <= 28) {
    list.push({
      permission: PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
      title: 'Storage Write',
      description: 'Saves received files directly into Downloads/RSync',
    });
  }

  return list;
}

export async function checkMissingPermissions(): Promise<RequiredPermissionInfo[]> {
  const required = getRequiredAndroidPermissions();
  if (required.length === 0) return [];

  const missing: RequiredPermissionInfo[] = [];
  for (const item of required) {
    try {
      const granted = await PermissionsAndroid.check(item.permission);
      if (!granted) {
        missing.push(item);
      }
    } catch {
      // Ignore unsupported permission checks on custom ROMs
    }
  }
  return missing;
}

export async function requestMissingPermissions(
  missing: RequiredPermissionInfo[]
): Promise<PermissionRequestOutcome> {
  if (Platform.OS !== 'android' || missing.length === 0) {
    return { allGranted: true, stillMissing: [], permanentlyDenied: false };
  }

  const results = await PermissionsAndroid.requestMultiple(
    missing.map((item) => item.permission)
  );

  const stillMissing: RequiredPermissionInfo[] = [];
  let permanentlyDenied = false;

  for (const item of missing) {
    const status = results[item.permission];
    if (status !== PermissionsAndroid.RESULTS.GRANTED) {
      stillMissing.push(item);
      if (status === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
        permanentlyDenied = true;
      }
    }
  }

  return {
    allGranted: stillMissing.length === 0,
    stillMissing,
    permanentlyDenied,
  };
}
