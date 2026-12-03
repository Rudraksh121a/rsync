import { DEFAULT_HTTP_PORT } from '../shared/protocol';

export interface ParsedQrConnection {
  baseUrl: string;
  host: string;
  port: number;
  secret: string | null;
  token: string | null;
  rawUrl: string;
}

const IPV4_OR_HOST_PORT_RE =
  /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)(?::\d{1,5})?(?:[/?#].*)?$/;

/**
 * Parses an RSync connection QR payload (e.g. `http://192.168.1.42:8080/?secret=abcd1234`)
 * or a manually entered host/URL into a normalized HTTP base URL and pairing credentials.
 */
export function parseQrConnectionUrl(rawInput: string): ParsedQrConnection {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('QR code is empty');
  }
  if (/\s/.test(trimmed)) {
    throw new Error('Not a valid RSync connection URL');
  }

  let candidate = trimmed;
  if (/^rsync:\/\//i.test(candidate)) {
    candidate = `http://${candidate.slice('rsync://'.length)}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (!IPV4_OR_HOST_PORT_RE.test(candidate)) {
      throw new Error('Not an RSync connection QR code');
    }
    candidate = `http://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Not a valid RSync connection URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Not an RSync connection QR code');
  }

  const host = parsed.hostname;
  if (!host) {
    throw new Error('Connection URL is missing a host address');
  }

  const explicitPort = parsed.port ? Number(parsed.port) : null;
  const isBareIpOrHostWithoutScheme = !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const defaultPort =
    parsed.protocol === 'https:'
      ? 443
      : isBareIpOrHostWithoutScheme
        ? DEFAULT_HTTP_PORT
        : parsed.port
          ? Number(parsed.port)
          : 80;
  const port = explicitPort ?? defaultPort;

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('Invalid port in connection URL');
  }

  const secretParam = parsed.searchParams.get('secret')?.trim() || null;
  const tokenParam = parsed.searchParams.get('token')?.trim() || null;

  const portSuffix =
    (parsed.protocol === 'http:' && port === 80) ||
    (parsed.protocol === 'https:' && port === 443)
      ? ''
      : `:${port}`;
  const baseUrl = `${parsed.protocol}//${host}${portSuffix}`;

  return {
    baseUrl,
    host,
    port,
    secret: secretParam,
    token: tokenParam,
    rawUrl: trimmed,
  };
}
