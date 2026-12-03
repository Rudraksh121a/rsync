# RDrop — Software Requirements Specification (SRS)

**Version:** 1.0.0  
**Status:** Baseline Approved for Iterative TDD Execution  
**Last Updated:** 2026-11-30  
**Product Positioning:** *RDrop — Share locally. No internet needed.* (`getunidrop.app`)  
**Core Promise:** Fast, private, account-free file and text sharing between nearby devices over local Wi-Fi or mobile hotspot.

---

## Table of Contents

1. [Introduction & Product Overview](#1-introduction--product-overview)
2. [System Context & Core Architecture](#2-system-context--core-architecture)
3. [Technology Stack & Bun Workspace Tooling](#3-technology-stack--bun-workspace-tooling)
4. [Functional Requirements](#4-functional-requirements)
5. [Non-Functional Requirements](#5-non-functional-requirements)
6. [Protocol, API & Data Specifications](#6-protocol-api--data-specifications)
7. [UI Theme & Design System](#7-ui-theme--design-system)
8. [Proposed Project Structure](#8-proposed-project-structure)
9. [Test-Driven Architecture (TDA) & Software Quality Plan](#9-test-driven-architecture-tda--software-quality-plan)
10. [Iterative Development Plan & Roadmap](#10-iterative-development-plan--roadmap)
11. [Requirements Traceability Matrix (RTM)](#11-requirements-traceability-matrix-rtm)
12. [Risks, Constraints & Mitigations](#12-risks-constraints--mitigations)

---

## 1. Introduction & Product Overview

### 1.1 Purpose
This Software Requirements Specification (SRS) defines the complete functional, non-functional, architectural, protocol, security, quality, and iterative delivery requirements for **RDrop**, an offline-first, cross-platform local-network file and text sharing application. It serves as the single source of truth for engineering, Test-Driven Development (TDD), Kotlin native module development, Expo/React Native UI development, and release verification.

### 1.2 Scope
RDrop enables zero-cloud, zero-account, zero-internet transfers of files (images, videos, PDFs, documents, archives, folders) and text (plain text, links, code snippets, clipboard content) between an **Android device** (acting as the primary server and native UI host) and **PCs or other devices** (connecting via standard web browsers such as Chrome or Firefox).

### 1.3 Core User Workflow
1. User opens **RDrop** on their Android phone.
2. User taps **Start Sharing**.
3. Android starts its embedded local HTTP + WebSocket server (and discovery broadcaster in Phase 3+).
4. RDrop displays the device's local IP address/port (e.g., `http://192.168.43.1:8080`) and a scannable **QR code**.
5. User connects the PC to the same Wi-Fi network or the Android device's mobile hotspot.
6. User scans the QR code or opens the displayed local URL in a PC browser (no PC installation required).
7. User transfers files and text bidirectionally with real-time progress, history, and transfer controls.

### 1.4 Design Principles
- **Offline-First:** Every UI asset, font, script, and protocol handler must be bundled locally inside the application. Zero external CDN, analytics, DNS, or cloud dependencies.
- **Zero Friction on PC:** Any modern browser serves as a full-featured client via locally served Expo Web assets.
- **Stream Everything:** Large files (e.g., multi-gigabyte videos) must be streamed chunk-by-chunk with constant memory footprint rather than buffered in RAM.
- **Test-Driven Architecture:** Business logic, state machines, protocol serialization, and transfer engines are decoupled from platform APIs behind explicit ports/interfaces so every requirement is verified first by automated tests using **Bun** (`bun test`) and **Kotlin JVM tests**.

---

## 2. System Context & Core Architecture

### 2.1 High-Level Architecture
RDrop follows a **Hexagonal (Ports & Adapters)** architecture across two runtimes on the Android host plus a browser client:

```mermaid
flowchart LR
    subgraph PC["PC / Client Browser (Chrome, Firefox)"]
        WEB["Expo Web UI (Bundled Static Assets)"]
        WS_C["WebSocket Client"]
        HTTP_C["HTTP Streaming Fetch / Form / Range"]
    end

    subgraph Android["Android Host Device (Primary Server)"]
        subgraph RN["Expo + React Native (TypeScript)"]
            UI["Android Screens & Components"]
            SVC["Domain Services (Connection, Transfer, Discovery)"]
            PROTO["Shared Protocol Contracts (shared/protocol.ts)"]
        end
        subgraph Native["Kotlin Native Module (modules/local-server)"]
            HTTP_S["Embedded HTTP Server (Streaming I/O)"]
            WS_S["WebSocket Hub"]
            DISC["mDNS (NsdManager) + UDP Broadcast"]
            FGS["Foreground Service + WifiLock / WakeLock"]
            SAF["Storage / ContentResolver / SAF Adapter"]
        end
    end

    WEB <-->|"HTTP / Static Assets"| HTTP_S
    HTTP_C <-->|"HTTP Upload/Download Streams"| HTTP_S
    WS_C <-->|"WS Real-Time Events"| WS_S
    UI <--> SVC
    SVC <--> PROTO
    SVC <-->|"Expo Module Bridge / JSI"| Native
    HTTP_S <--> SAF
    FGS --- HTTP_S
    FGS --- WS_S
```

### 2.2 Separation of Responsibilities
- **Expo + React Native (TypeScript):** Owns UI screens (`app/android`, `app/web`), reusable UI components (`components/`), shared protocol types/validators (`shared/protocol.ts`), transfer state machines, and orchestration services (`services/`).
- **Kotlin Native Module (`modules/local-server/android/`):** Owns capabilities Expo does not provide natively:
  - Embedded local HTTP server supporting streaming uploads/downloads and HTTP `Range` requests.
  - Local WebSocket server for bidirectional real-time events (progress, text messages, approvals, device status).
  - Android `ForegroundService` with persistent notification, `WifiLock`, and `WakeLock` to survive backgrounding.
  - Network interface enumeration (Wi-Fi + Hotspot/tethering interfaces like `wlan0`, `ap0`, `swlan0`).
  - mDNS (`NsdManager`) registration/discovery and UDP broadcast fallback.
  - Direct file streaming via `ContentResolver` / Storage Access Framework (SAF) URIs without copying entire files into RAM.
- **PC Web Client (`app/web/`):** Compiled via Expo Web into static HTML/JS/CSS assets during the build pipeline and bundled into the Android APK (`android/app/src/main/assets/web/`), then served directly by the embedded Android HTTP server at `/`.

---

## 3. Technology Stack & Bun Workspace Tooling

| Component | Technology | Role & Notes |
|---|---|---|
| **JS/TS Runtime & Package Manager** | **Bun** (`bun`, `bunx`, `bun test`) | Dependency management, script execution, workspace orchestration, contract/unit/integration test runner, static web asset verification |
| **Android Application** | Expo + React Native | Cross-platform UI shell, navigation, QR rendering, file picker, clipboard integration |
| **Language (App & Shared)** | TypeScript (`strict: true`) | End-to-end type safety across UI, services, and protocol schemas |
| **PC Web Interface** | Expo Web | Exported as static offline bundle embedded inside Android APK |
| **Android Native Networking** | Kotlin Native Module (Expo Modules API) | Bridge between TS services and Android native networking/storage/services |
| **Embedded Local HTTP Server** | Kotlin Embedded HTTP Server (e.g., Ktor CIO or Netty/NanoHTTPD-replacement streaming socket server) | Must support true `InputStream`/`OutputStream` chunked streaming, multipart streaming parser, and `Range` headers without buffering payloads in heap |
| **Real-Time Updates** | WebSocket | Live transfer progress, text feed, approval prompts, peer presence |
| **Device Discovery** | mDNS (`NsdManager`) + UDP Broadcast | Zero-config LAN discovery with UDP fallback |
| **File Transfer** | HTTP Streaming (Chunked / `Content-Length` / `Range`) | Bidirectional streaming directly between socket and disk/SAF URI |
| **Styling** | NativeWind / Tailwind CSS | Consistent responsive design across Android and PC Web |

### 3.1 Why Bun in This Architecture
- **Fast deterministic installs** (`bun.lock`) and sub-second script execution for Expo builds and codegen.
- **Native TypeScript execution** for protocol contract generators, mock HTTP/WS server harnesses, and build scripts that bundle Expo Web assets into Android native assets.
- **Built-in `bun test` runner** with fast watch mode, mocking, snapshot/assertion support, and coverage reporting for Test-Driven Architecture.

---

## 4. Functional Requirements

Each requirement uses a unique ID (`FR-XXX`), priority (`P0` = MVP, `P1` = Core, `P2` = Advanced/Security), target iteration, and verifiable acceptance criteria.

### 4.1 Server Lifecycle & Local Connectivity
- **FR-001 (P0, Iter 1): Start & Stop Local Server**
  - User can tap **Start Sharing** / **Stop Sharing** on Android.
  - Starting binds the HTTP and WebSocket server to an available port (default `8080`, fallback to ephemeral/next available port if occupied) on `0.0.0.0` or active LAN interfaces.
  - Stopping gracefully closes active WebSocket connections, aborts or drains active transfers with status updates, and releases sockets and locks.
- **FR-002 (P0, Iter 1): Network Interface Detection (Wi-Fi & Hotspot)**
  - System detects active IPv4 local addresses across Wi-Fi (`wlan*`) and Android Mobile Hotspot / Tethering interfaces (`ap*`, `swlan*`, `rndis*`) while ignoring loopback (`127.0.0.1`) and cellular WAN interfaces (`rmnet*`).
  - If multiple local interfaces exist, UI displays the primary recommended URL and allows switching/viewing alternate interface IPs.
- **FR-003 (P0, Iter 1): QR Code & Connection URL Display**
  - While sharing is active, Android displays the full connection URL (e.g., `http://192.168.1.42:8080` or `http://192.168.1.42:8080/?token=...` in Iter 5) and an offline-generated QR code encoding that exact URL.
- **FR-004 (P0, Iter 1): Offline PC Web Interface Serving**
  - Opening the displayed URL in Chrome, Firefox, Edge, or Safari loads the bundled Expo Web UI directly from the Android server with zero internet calls.
- **FR-005 (P1, Iter 3): Graceful Network Change Handling**
  - When Wi-Fi disconnects, IP changes, or hotspot toggles, Android detects `ConnectivityManager.NetworkCallback` events, updates the displayed IP/QR code, notifies connected clients if reachable, or transitions cleanly to a "Waiting for Network" state without crashing.

### 4.2 File Sharing (Bidirectional Streaming)
- **FR-010 (P0/P1, Iter 1–2): Android-to-PC File Sharing (Download)**
  - Android user selects one or more files (images, videos, PDFs, documents, arbitrary MIME types) via system picker and queues them for sharing.
  - PC Web UI displays available shared files with name, size, MIME type/icon, and Download action.
  - Downloading streams bytes directly from Android `ContentResolver` / file descriptor to the HTTP response stream.
- **FR-011 (P0/P1, Iter 1–2): PC-to-Android File Sharing (Upload)**
  - PC Web user selects or drags-and-drops files (or picks via file input) to send to Android.
  - Upload streams request body directly to a temporary staging file / Android `MediaStore` or SAF target directory without holding the file in memory.
- **FR-012 (P1, Iter 2): Large File Streaming & HTTP Range Support**
  - Files larger than device available RAM (e.g., 2 GB–10 GB+) must transfer without `OutOfMemoryError`.
  - Server supports HTTP `Accept-Ranges: bytes` and `Range: bytes=<start>-<end>` (returning `206 Partial Content`) for downloads, and offset-based chunk/resume uploads (`FR-033`).
- **FR-013 (P2, Iter 4): Multiple File Transfers & Batch Queues**
  - Users can queue multiple files simultaneously with configurable concurrency limits (e.g., max 2–3 concurrent stream transfers to protect I/O and Wi-Fi bandwidth) and per-file + overall batch progress.
- **FR-014 (P2, Iter 4): Folder Sharing**
  - PC or Android user can select a folder. Folder contents preserve relative directory hierarchy, either transferred as structured relative paths in a batch manifest or streamed on-the-fly as an uncompressed/store ZIP stream (`application/zip`, zero temp archive duplication where possible).

### 4.3 Text & Clipboard Sharing
- **FR-020 (P0, Iter 1): Bidirectional Text & Link Sharing**
  - Android and PC users can send plain text, URLs (auto-detected and clickable locally), and code snippets (monospaced preview).
  - Messages arrive in real time via WebSocket and are persisted in the current session feed.
- **FR-021 (P1, Iter 2): One-Tap Copy & Clipboard Share**
  - Both Android and PC interfaces provide one-tap **Copy to Clipboard** on received text items and a **Paste & Send** shortcut.

### 4.4 Transfer Management
- **FR-030 (P1, Iter 2): Real-Time Progress Indicators**
  - UI displays bytes transferred, total bytes, percentage, transfer speed (MB/s), and estimated time remaining (ETA), throttled appropriately (e.g., every 100–250 ms or 1% delta) so UI rendering remains smooth.
- **FR-031 (P1, Iter 2): Cancel & Retry Transfers**
  - Either sender or receiver can cancel an active or queued transfer; partial temp files are cleaned up (or retained cleanly if resumable) and sockets closed immediately.
  - Failed or cancelled transfers offer a **Retry** action.
- **FR-032 (P2, Iter 4): Persistent Transfer History**
  - Completed, failed, and cancelled transfers (metadata: filename, size, direction, peer name, timestamp, status, local URI/path) are saved locally (SQLite / MMKV / AsyncStorage) and viewable in `transfers.tsx` and the web history panel, with an option to clear history.
- **FR-033 (P2, Iter 4): Resume Interrupted Transfers**
  - If Wi-Fi drops mid-transfer or a transfer pauses, the receiver tracks verified byte offsets (`transferId` + file checksum/size fingerprint). Upon reconnection, client requests/sends remaining bytes from the last committed offset instead of restarting from byte 0.

### 4.5 Device Discovery & Diagnostics
- **FR-040 (P1, Iter 3): mDNS Service Advertisement & Discovery**
  - Active RDrop servers register `_rdrop._tcp.local.` via Android `NsdManager`, advertising device name, protocol version, port, and capability flags.
  - RDrop peers on the same subnet discover nearby RDrop instances automatically and display them as `DeviceCard` items in `nearby.tsx`.
- **FR-041 (P1, Iter 3): UDP Broadcast Discovery Fallback**
  - When mDNS multicast is restricted or slow, RDrop broadcasts/listens for signed/versioned JSON discovery beacons on a dedicated UDP port (e.g., `53317`) with exponential backoff / rate limiting.
- **FR-042 (P1, Iter 3): Wi-Fi Client Isolation Detection & Guidance**
  - If a user cannot reach the server despite being on the same SSID (common on public/guest Wi-Fi with AP/Client Isolation), RDrop provides a clear diagnostic hint ("Router may have AP/Client Isolation enabled — try enabling Mobile Hotspot on your phone") and quick hotspot shortcut guidance.

### 4.6 Security, Privacy & Access Control
- **FR-050 (P0, Iter 1): Path Traversal & Filename Sanitization**
  - All uploaded filenames and relative folder paths are strictly sanitized (`..`, absolute paths, null bytes, control chars, symlink escapes rejected) and confined within the designated RDrop receive directory.
- **FR-051 (P2, Iter 5): Pairing Authentication (PIN / QR Session Secret)**
  - When enabled (default ON in Phase 5), each sharing session generates a cryptographically random ephemeral pairing token (embedded in QR URL) and/or 6-digit PIN displayed on Android.
  - Unauthenticated requests to transfer, text, or WebSocket endpoints return `401 Unauthorized` and prompt the browser user to enter the 6-digit PIN to exchange for a short-lived session token.
- **FR-052 (P2, Iter 5): Receiver Approval Workflow**
  - Incoming connection or transfer batches can require explicit user approval on Android ("Allow `Chrome on Windows` to send 3 files (124 MB)? [Accept] [Reject]"), with an optional "Trust for this session" toggle.
- **FR-053 (P2, Iter 5): Secure Transfer Sessions & Integrity**
  - Support optional HTTPS/WSS with ephemeral self-signed session cert or application-layer payload verification (SHA-256 integrity verification on completed files) plus strict origin/host validation to mitigate DNS rebinding and CSRF from external websites.

---

## 5. Non-Functional Requirements

| ID | Category | Requirement & Target Metric | Verification Method |
|---|---|---|---|
| **NFR-001** | **Offline Operation** | 100% of core functionality works with airplane mode + Wi-Fi/hotspot enabled and zero internet route. Zero outbound external HTTP/DNS requests. | Network-isolated E2E test & static asset audit |
| **NFR-002** | **Memory Efficiency** | Streaming transfers must use bounded fixed-size buffers (e.g., `64 KB`–`256 KB` chunks). Heap growth during a `500 MB+` transfer must remain `< 32 MB` above baseline; zero full-file byte arrays in RAM. | Automated streaming memory-ceiling test |
| **NFR-003** | **Throughput** | Achieve >= 70% of available Wi-Fi / Hotspot TCP link throughput (target >= 20 MB/s on 5 GHz Wi-Fi AC/AX) with <= 15% overhead vs raw TCP socket transfer. | Local benchmark harness |
| **NFR-004** | **Background Reliability** | Active transfers continue uninterrupted when Android screen turns off or app moves to background, managed via Android `ForegroundService` + `WifiLock` + `WakeLock`. | Android instrumentation / manual background soak test |
| **NFR-005** | **Startup Latency** | Tapping **Start Sharing** starts the local HTTP/WS server and renders the QR code in `< 500 ms` on mid-range Android hardware. | Integration timing test |
| **NFR-006** | **Security / Isolation** | Reject path traversal, CSRF/cross-origin unauthorized writes, and brute-force PIN attempts (rate-limit after 5 failed attempts). Never expose arbitrary device filesystem paths outside shared items / receive folder. | Automated security unit & HTTP contract tests |
| **NFR-007** | **Compatibility** | Android 8.0 (API 26) through Android 15+; PC browsers: Chrome, Firefox, Edge, Safari (latest 2 major versions). | Compatibility matrix & Web E2E tests |
| **NFR-008** | **Code Quality & Maintainability** | Strict TypeScript (`strict: true`, no `any` in `shared/` or `services/`), >= 85% unit/contract test coverage on domain & protocol logic, zero lint/type errors in CI. | Bun test + TypeScript + linter CI gate |

---

## 6. Protocol, API & Data Specifications

All wire contracts live in `shared/protocol.ts` as the **Single Source of Truth**. Kotlin native handlers and TypeScript services must pass shared JSON fixture contract tests.

### 6.1 Discovery Payloads (Phase 3)
- **mDNS Service Type:** `_rdrop._tcp.local.`
- **TXT Records:** `v=1`, `id=<ephemeralDeviceId>`, `name=<deviceName>`, `platform=android`, `auth=<required|none>`
- **UDP Beacon (Port `53317`):**
```json
{
  "protocol": "rdrop",
  "version": 1,
  "deviceId": "a9f1c2d4",
  "deviceName": "Pixel 8",
  "platform": "android",
  "port": 8080,
  "authRequired": false,
  "capabilities": ["stream", "range", "text", "resume"]
}
```

### 6.2 HTTP REST & Streaming Endpoints

| Method | Path | Purpose | Request / Query / Headers | Response |
|---|---|---|---|---|
| `GET` | `/` & `/assets/*` | Serve bundled Expo Web UI | Standard browser GET | `200 OK`, static HTML/JS/CSS (`Cache-Control: no-store` for `index.html`) |
| `GET` | `/api/v1/info` | Device info, server version, auth status, capabilities | `Authorization` (if paired) | `200 OK` JSON (`ServerInfo`) |
| `POST` | `/api/v1/auth/pair` | Exchange 6-digit PIN or QR secret for session bearer token | `{ "pin": "123456" }` or `{ "secret": "..." }` | `200 OK` `{ "token": "...", "expiresAt": ... }` or `401`/`429` |
| `GET` | `/api/v1/files` | List files currently shared by Android | Auth header | `200 OK` `{ "items": SharedFileMeta[] }` |
| `GET` | `/api/v1/files/:fileId/download` | Stream file from Android to PC | Optional `Range: bytes=start-end` | `200 OK` or `206 Partial Content` (`Accept-Ranges: bytes`, `Content-Disposition: attachment; filename="..."`) |
| `GET` | `/api/v1/folders/:folderId/archive` | Stream folder as on-the-fly ZIP archive (Phase 4) | Auth header | `200 OK` `application/zip` chunked stream |
| `POST` | `/api/v1/transfers/init` | Pre-register an upload batch (for approval & resume tracking) | `{ "files": [{ "clientId", "name", "relativePath?", "size", "mimeType", "sha256?" }] }` | `200 OK` `{ "batchId", "status": "approved|pending_approval", "files": [{ "transferId", "offset": 0 }] }` |
| `PUT` / `POST` | `/api/v1/transfers/:transferId/upload` | Stream raw bytes or chunk from PC to Android | `Content-Length`, optional `Content-Range: bytes start-end/total`, `X-Transfer-Offset` | `200 OK` `{ "transferId", "receivedBytes", "status": "completed" }` |
| `POST` | `/api/v1/transfers/:transferId/cancel` | Cancel an active transfer | Auth header | `200 OK` `{ "transferId", "status": "cancelled" }` |
| `GET` | `/api/v1/text` | Retrieve session text/clipboard items | Auth header | `200 OK` `{ "messages": TextItem[] }` |
| `POST` | `/api/v1/text` | Send text/link/code snippet from PC to Android | `{ "content": "...", "kind": "text|link|code" }` | `201 Created` `TextItem` |

### 6.3 WebSocket Real-Time Channel (`/ws/v1`)
Authenticated via `?token=<sessionToken>` (in Phase 5) or direct upgrade (in Phase 1–4).

**Server -> Client Events:**
- `server.hello`: `{ type, sessionId, deviceName, protocolVersion }`
- `files.updated`: `{ type, items: SharedFileMeta[] }`
- `text.received`: `{ type, item: TextItem }`
- `transfer.progress`: `{ type, transferId, direction, bytesTransferred, totalBytes, speedBps, status }`
- `transfer.state`: `{ type, transferId, status: "pending"|"active"|"paused"|"completed"|"failed"|"cancelled", error? }`
- `pairing.approval_required` / `pairing.approved` / `pairing.rejected`

**Client -> Server Events:**
- `ping`: `{ type: "ping", ts }` (answered by `pong` for connection health monitoring)
- `text.send`: `{ type: "text.send", content, kind }`
- `transfer.cancel`: `{ type: "transfer.cancel", transferId }`

### 6.4 Wire & Transfer State Machine

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> PendingApproval: Requires receiver approval
    Queued --> Active: Approved / Auto-accept
    PendingApproval --> Active: Receiver accepts
    PendingApproval --> Rejected: Receiver rejects
    Active --> Paused: Network drop / User pause
    Active --> Completed: bytesTransferred == totalBytes (+ checksum ok)
    Active --> Failed: I/O or socket error
    Active --> Cancelled: User cancel
    Paused --> Active: Resume from committed offset
    Failed --> Queued: User retry
    Cancelled --> [*]
    Rejected --> [*]
    Completed --> [*]
```

---

## 7. UI Theme & Design System

RDrop uses a unified, high-contrast color palette shared across the Expo Android application, the bundled Expo Web PC interface (via **NativeWind / Tailwind CSS**), and native Android notification/status-bar styling. All color tokens live in `shared/theme.ts` and are wired into `tailwind.config.js`.

### 7.1 Color Palette Tokens

| Token | Hex Value | Source Constant | Role & Usage Guidelines |
|---|---|---|---|
| `primary` | `#37474F` | `Color(0xff37474F)` | Primary brand color, primary action buttons (**Start Sharing**, **Send**), active tab indicators, progress bar fills, Android status bar / notification accent |
| `background` | `#DEE4E7` | `Color(0xffDEE4E7)` | Global screen and web viewport canvas background, subtle secondary surface framing |
| `white` | `#FFFFFF` | `Color(0xffffffff)` | Elevated card surfaces (`DeviceCard`, transfer items, QR container), modal dialogs, text/icons placed on `primary` backgrounds |
| `black` | `#222222` | `Color(0xff222222)` | Primary body copy, headings, filenames, QR code foreground modules, high-emphasis icons |
| `label` | `#757575` | `Color(0xff757575)` | Secondary labels, file sizes, transfer speeds/ETA captions, timestamps, input placeholders, muted icons |

### 7.2 Token Definitions (`shared/theme.ts` & NativeWind)

```ts
export const themeColors = {
  primary: '#37474F',
  background: '#DEE4E7',
  white: '#FFFFFF',
  black: '#222222',
  label: '#757575',
} as const;
```

- **Tailwind / NativeWind Mapping (`tailwind.config.js`):** Expose `primary`, `background`, `white`, `black`, and `label` under `theme.extend.colors` so both Android (`className="bg-background text-black"`) and PC Web share identical styling without hardcoded hex literals in components.
- **Accessibility Contrast:** `black` (`#222222`) on `white` (`#FFFFFF`) and `white` (`#FFFFFF`) on `primary` (`#37474F`) exceed WCAG AA contrast (`>= 4.5:1`). `label` (`#757575`) is reserved for secondary metadata on `white` surfaces or large text.

---

## 8. Proposed Project Structure

Aligned with the proposed `rdrop/` structure, enhanced for Bun workspaces, test-driven architecture, and clean native-to-TS separation:

```text
rdrop/
├── doc/
│   └── SRS.md                          # This Software Requirements Specification
├── app/
│   ├── android/                        # Expo Router screens for Android native UI
│   │   ├── _layout.tsx
│   │   ├── index.tsx                   # Share Hub (Start/Stop server, IP, QR, quick send)
│   │   ├── nearby.tsx                  # Discovered devices (mDNS / UDP)
│   │   ├── transfers.tsx               # Active transfers & persistent history
│   │   └── settings.tsx                # Device name, save folder, security PIN, approval toggle
│   └── web/                            # Expo Web interface served locally to PC browsers
│       ├── index.tsx                   # Main browser workspace (Upload, Download, Text, History)
│       └── components/                 # Web-specific drag-drop & responsive adapters
├── components/                         # Shared cross-platform UI components (NativeWind)
│   ├── DeviceCard.tsx
│   ├── FilePicker.tsx
│   ├── TextSharePanel.tsx
│   └── TransferProgress.tsx
├── services/                           # Pure TypeScript domain services (Ports & Adapters)
│   ├── ports/                          # Interfaces for native server, storage, discovery, clock
│   │   ├── localServerPort.ts
│   │   ├── discoveryPort.ts
│   │   └── transferStorePort.ts
│   ├── connection.ts                   # Server lifecycle, network state, QR URL builder
│   ├── fileTransfer.ts                 # Transfer queue, state machine, progress throttling, resume
│   ├── discovery.ts                    # Peer list deduplication, staleness expiry, mDNS/UDP merge
│   └── security.ts                     # Filename sanitization, token/PIN helpers, rate-limit logic
├── modules/
│   └── local-server/                   # Expo Native Module
│       ├── index.ts                    # Typed TS bridge + EventEmitter wrapper
│       ├── expo-module.config.json
│       └── android/
│           ├── build.gradle
│           └── src/
│               ├── main/java/app/getunidrop/rdrop/localserver/
│               │   ├── LocalServerModule.kt
│               │   ├── HttpServerEngine.kt
│               │   ├── MultipartStreamParser.kt
│               │   ├── WebSocketHub.kt
│               │   ├── DiscoveryManager.kt
│               │   ├── TransferForegroundService.kt
│               │   ├── NetworkAddressResolver.kt
│               │   └── PathSanitizer.kt
│               └── test/java/app/getunidrop/rdrop/localserver/
│                   └── ...             # JUnit5 + MockK Kotlin unit/streaming tests
├── shared/
│   ├── protocol.ts                     # Canonical types, endpoints, status enums, validation schemas
│   ├── theme.ts                        # Canonical color & spacing theme tokens (primary, background, white, black, label)
│   └── contracts/                      # Shared JSON golden fixtures tested by both Bun & Kotlin
├── tests/                              # Bun test suites (unit, contract, streaming, web E2E)
│   ├── unit/
│   ├── contract/
│   ├── integration/
│   └── fixtures/
├── scripts/
│   └── bundle-web.ts                   # Bun script to export Expo Web into Android assets
├── bunfig.toml                         # Bun test configuration & coverage settings
├── tailwind.config.js                  # NativeWind / Tailwind config wired to shared/theme.ts
├── tsconfig.json                       # Strict TypeScript config
└── package.json                        # Bun scripts, dependencies, lint/test commands
```

---

## 9. Test-Driven Architecture (TDA) & Software Quality Plan

Software quality is built into the architecture from Iteration 0 rather than tested as an afterthought.

### 9.1 Core TDA Principles
1. **Red-Green-Refactor Discipline:** Every new service method, protocol endpoint, state transition, and Kotlin parser begins with a failing test written before production implementation.
2. **Ports & Adapters for 100% Host-Testable Domain Logic:**
   - TypeScript services (`services/connection.ts`, `services/fileTransfer.ts`, `services/discovery.ts`, `services/security.ts`) must **never** import Android native APIs directly. Instead, they accept port interfaces (`LocalServerPort`, `DiscoveryPort`, `TransferStorePort`).
   - Consequently, the entire domain layer, queue logic, retry/resume state machine, and UI logic run deterministically in **`bun test`** in milliseconds without an Android emulator.
3. **Contract-First Cross-Language Verification:**
   - `shared/protocol.ts` and `shared/contracts/*.json` define exact request/response/WebSocket payloads.
   - Both `bun test` (TypeScript side) and Gradle `test` (Kotlin side) execute contract tests against the exact same golden JSON fixtures to eliminate serialization drift.

### 9.2 Test Pyramid & Tooling

| Layer | Runner / Tools | Scope | Target Speed |
|---|---|---|---|
| **L1: TypeScript Unit & State Machine** | `bun test` | Protocol validation, `PathSanitizer` mirror, transfer state machine, progress throttling, discovery peer TTL/dedup, PIN/rate-limiter | `< 2s` |
| **L2: Contract & Mock Server Streaming** | `bun test` + Bun `Bun.serve` test server | Full HTTP REST, WebSocket events, chunked streaming, `Range` partial responses, cancel/resume edge cases | `< 5s` |
| **L3: Kotlin Native Unit & Streaming** | Gradle JUnit5 + MockK + real loopback TCP sockets | `HttpServerEngine`, `MultipartStreamParser`, `PathSanitizer`, `NetworkAddressResolver`, `WebSocketHub`, `Range` byte offsets | `< 15s` |
| **L4: Component & Web UI Tests** | `bun test` + React Testing Library / Playwright (against Bun mock protocol server) | `DeviceCard`, `TransferProgress`, `app/web` upload/download/text flows on Chromium & Firefox | `< 30s` |
| **L5: Android Device / Emulator E2E** | Expo Dev Client / APK + `adb` + Playwright | Real Android server <-> PC browser over local network, background service soak test, hotspot test | Per iteration milestone |

### 9.3 Mandatory Software Quality Gates (CI / Pre-Merge)
Every iteration step must pass all gates before merging:
1. **Type Safety Gate:** `bunx tsc --noEmit` exits `0` (`strict: true`, `noUncheckedIndexedAccess: true`).
2. **Static Analysis & Formatting Gate:** Biome or ESLint + Prettier (`bun run lint`) and Kotlin `ktlint` / `detekt` pass with zero warnings on changed modules.
3. **Bun Test & Coverage Gate:** `bun test --coverage` passes 100%; `services/` and `shared/` maintain **>= 90% line/branch coverage**.
4. **Kotlin Test Gate:** `./gradlew test` passes 100%; critical security (`PathSanitizer`) and streaming (`HttpServerEngine`, `MultipartStreamParser`) classes maintain **>= 85% coverage**.
5. **Streaming Memory Fitness Test:** Automated test streams a >= `200 MB` synthetic file through the HTTP server and asserts heap RSS/delta stays bounded (`< 32 MB` growth), enforcing **NFR-002** continuously.
6. **Offline Audit Gate:** Automated check scans the exported `app/web` bundle and APK assets to assert zero external `http://` / `https://` URLs (excluding local/schema literals or documentation links if stripped).

---

## 10. Iterative Development Plan & Roadmap

Development proceeds in **6 structured iterations** (Iteration 0 foundation + Iterations 1–5 matching the 5 roadmap phases). No iteration begins implementation until its TDD test specifications are written and verified failing (Red).

---

### Iteration 0 — Architecture Foundation, Protocol Contracts & Quality Harness
**Goal:** Establish the Bun workspace, strict TypeScript configuration, `shared/protocol.ts`, Ports & Adapters skeletons, CI quality gates, and cross-language contract fixtures.

- **In-Scope:**
  - Initialize `package.json`, `bunfig.toml`, `tsconfig.json`, Expo skeleton, NativeWind setup, and `shared/theme.ts` (`primary: #37474F`, `background: #DEE4E7`, `white: #FFFFFF`, `black: #222222`, `label: #757575`) wired into `tailwind.config.js`.
  - Define `shared/protocol.ts` (v1 types, error codes, state enums, endpoint constants).
  - Create `services/ports/*` interfaces and in-memory test fakes (`FakeLocalServerPort`, `FakeDiscoveryPort`).
  - Set up Kotlin module scaffolding (`modules/local-server/android`) with Gradle JUnit5 test runner.
- **TDD Tests Written First:**
  - Protocol schema validator tests (`tests/unit/protocol.test.ts`).
  - Golden fixture parity tests (`tests/contract/fixtures.test.ts` + Kotlin `ContractFixtureTest.kt`).
- **Exit Criteria:**
  - `bun test`, `bunx tsc --noEmit`, `bun run lint`, and `./gradlew test` all pass in CI on an empty green baseline.

---

### Iteration 1 (Phase 1 — MVP) — Embedded Local Server, QR Connection & Basic Transfer
**Goal:** Deliver a working offline Android-to-PC and PC-to-Android basic file & text sharing flow via Expo + Kotlin embedded server + bundled Expo Web UI.

- **In-Scope Requirements:** `FR-001`, `FR-002`, `FR-003`, `FR-004`, `FR-010` (basic), `FR-011` (basic), `FR-020`, `FR-050`.
- **Implementation Deliverables:**
  - Kotlin `NetworkAddressResolver` (Wi-Fi & Hotspot IPv4 detection), `PathSanitizer`, `HttpServerEngine` (serving static web assets + `/api/v1/info`, `/api/v1/files`, basic upload/download, `/api/v1/text`), and `WebSocketHub` (basic text broadcast).
  - Bun build script (`scripts/bundle-web.ts`) exporting `app/web` static bundle into Android assets.
  - Android `app/android/index.tsx` (Start/Stop button, IP display, QR code) + `app/web` basic UI (file upload form, shared files list, text box).
- **TDD Tests Written First:**
  - `PathSanitizerTest.kt` (rejects `../`, `\0`, absolute paths, Windows drive letters, URL-encoded traversal `%2e%2e`).
  - `NetworkAddressResolverTest.kt` (filters loopback `127.0.0.1` and cellular `rmnet`, prioritizes `wlan`/`ap` interfaces).
  - `connection.test.ts` (start/stop state transitions, QR URL formatting, port conflict fallback).
  - `HttpServerMvpTest.kt` & `web-mvp.e2e.test.ts` (serves `index.html`, sends/receives text, uploads/downloads small file).
- **Exit Criteria:**
  - End-to-end manual & automated test on Android + PC browser over offline Wi-Fi/Hotspot: start server -> scan/open URL -> share text & file both ways.

---

### Iteration 2 (Phase 2 — Bidirectional Streaming & Real-Time Progress)
**Goal:** Replace any simple file handling with true bounded-memory HTTP streaming, HTTP `Range` support, real-time WebSocket progress, and cancel/retry controls.

- **In-Scope Requirements:** `FR-010`, `FR-011`, `FR-012`, `FR-021`, `FR-030`, `FR-031`, `NFR-002`, `NFR-003`.
- **Implementation Deliverables:**
  - Kotlin streaming multipart/raw body reader writing fixed `64 KB`–`256 KB` buffers directly to `ContentResolver` / File `OutputStream`.
  - Kotlin `Range` download handler (`206 Partial Content`, `Content-Range`, `Accept-Ranges`).
  - `services/fileTransfer.ts` managing upload/download state machine, progress throttling (`150 ms` / `1%` cadence), ETA calculation, cancel, and retry.
  - `components/TransferProgress.tsx` and clipboard actions (`FR-021`).
- **TDD Tests Written First:**
  - `fileTransfer.test.ts` (state transitions, throttled progress emission, cancel cleanup, retry queue behavior).
  - `StreamingMemoryTest.kt` (streams `250 MB` synthetic payload through loopback HTTP server and asserts JVM heap delta `< 32 MB`).
  - `RangeDownloadTest.kt` (full download, middle byte slice, suffix range, invalid range `416`).
  - `CancelTransferTest.kt` (aborts mid-stream socket cleanly without leaving corrupt finalized files).
- **Exit Criteria:**
  - `1 GB+` video transfers reliably between Android and PC browser with smooth live progress and flat memory profile.

---

### Iteration 3 (Phase 3 — Automatic Device Discovery & Network Resilience)
**Goal:** Enable automatic peer discovery on local networks via mDNS with UDP fallback, handle network changes gracefully, and detect Wi-Fi client isolation.

- **In-Scope Requirements:** `FR-005`, `FR-040`, `FR-041`, `FR-042`.
- **Implementation Deliverables:**
  - Kotlin `DiscoveryManager` implementing `NsdManager` (`_rdrop._tcp.local.`) and UDP broadcast fallback (`53317`) with lifecycle cleanup.
  - `ConnectivityManager.NetworkCallback` observer pushing live interface/IP updates to `services/connection.ts`.
  - `services/discovery.ts` merging mDNS + UDP peers, deduplicating by `deviceId`, and expiring stale peers.
  - `app/android/nearby.tsx` + `components/DeviceCard.tsx` + client-isolation diagnostic banner.
- **TDD Tests Written First:**
  - `discovery.test.ts` (merges mDNS + UDP records for same `deviceId`, expires peers after TTL, handles malformed UDP beacons safely).
  - `networkResilience.test.ts` (IP change regenerates QR URL, Wi-Fi drop transitions server state safely without crash).
  - `DiscoveryCodecTest.kt` (UDP JSON beacon encode/decode + version mismatch handling).
- **Exit Criteria:**
  - Nearby RDrop devices appear automatically in `nearby.tsx`; toggling Wi-Fi or switching to Hotspot recovers gracefully without app restart.

---

### Iteration 4 (Phase 4 — Advanced Features: Batch, Folders, Background Service & Resume)
**Goal:** Support multi-file queues, folder streaming, Android Foreground Service execution, persistent transfer history, and resumable interrupted transfers.

- **In-Scope Requirements:** `FR-013`, `FR-014`, `FR-032`, `FR-033`, `NFR-004`.
- **Implementation Deliverables:**
  - Kotlin `TransferForegroundService` with `NotificationChannel`, active progress notification, `WifiLock`, and `WakeLock` released automatically when sharing stops or transfers finish.
  - Multi-file concurrency scheduler (`maxConcurrent = 2`) in `services/fileTransfer.ts`.
  - On-the-fly streaming ZIP generator for folder downloads and relative-path batch manifest for folder uploads.
  - Offset-based resume protocol (`/api/v1/transfers/init` offset lookup + `Content-Range` append + SHA-256 verification).
  - Persistent local transfer history store powering `app/android/transfers.tsx` and web history tab.
- **TDD Tests Written First:**
  - `batchQueue.test.ts` (concurrency cap enforcement, mixed success/failure batch summary).
  - `resumeTransfer.test.ts` & `ResumeServerTest.kt` (interrupt upload at 40%, reconnect, verify resume starts at committed offset and produces byte-identical final file).
  - `ZipStreamFolderTest.kt` (streams nested directory tree to ZIP output stream without creating temp archive file).
  - `historyStore.test.ts` (persistence, sorting, clearing).
- **Exit Criteria:**
  - Interrupted large upload resumes cleanly; folder transfers preserve hierarchy; transfers continue with screen locked for >= 10 minutes.

---

### Iteration 5 (Phase 5 — Security Hardening & Play Store Release Readiness)
**Goal:** Add pairing authentication, receiver approval UX, session hardening, and complete release engineering for Google Play Store distribution.

- **In-Scope Requirements:** `FR-051`, `FR-052`, `FR-053`, `NFR-006`, `NFR-007`.
- **Implementation Deliverables:**
  - Ephemeral QR session secret + 6-digit PIN pairing (`/api/v1/auth/pair`) with constant-time comparison and exponential backoff rate-limiting (`429 Too Many Requests`).
  - Receiver approval modal on Android (`Allow/Reject` incoming peer or batch) synced with WebSocket `pending_approval` state.
  - Host/Origin header validation (DNS rebinding & CSRF protection) + optional self-signed TLS/HTTPS session mode + post-transfer SHA-256 verification.
  - `app/android/settings.tsx` security preferences (Require PIN, Require Approval, Custom Receive Folder, Device Name).
  - Play Store release configuration (ProGuard/R8 rules for Kotlin server & Expo modules, permissions audit, privacy policy confirming zero data collection, signed AAB build).
- **TDD Tests Written First:**
  - `security.test.ts` (PIN brute-force lockout after 5 failures, token expiration, CSRF/Origin rejection).
  - `approvalFlow.test.ts` (upload blocked in `pending_approval` until Android user approves; reject cleans up state and returns `403`).
  - `AuthFilterTest.kt` (unauthenticated requests to `/api/v1/files`, `/api/v1/text`, `/ws/v1` return `401`).
- **Exit Criteria:**
  - Full security regression suite passes; signed Android `.aab` passes offline test matrix across Android 10–15 and Chrome/Firefox web clients.

---

## 11. Requirements Traceability Matrix (RTM)

| Req ID | Summary | Iteration | Primary Module(s) | Primary Verification Test(s) |
|---|---|---|---|---|
| `FR-001`–`FR-004` | Server lifecycle, IP/QR, offline web UI | Iter 1 | `connection.ts`, `HttpServerEngine.kt`, `NetworkAddressResolver.kt` | `connection.test.ts`, `HttpServerMvpTest.kt` |
| `FR-005` | Graceful network changes | Iter 3 | `connection.ts`, `NetworkCallback` | `networkResilience.test.ts` |
| `FR-010`–`FR-012` | Bidirectional streaming + Range | Iter 1–2 | `fileTransfer.ts`, `HttpServerEngine.kt`, `MultipartStreamParser.kt` | `StreamingMemoryTest.kt`, `RangeDownloadTest.kt` |
| `FR-013`–`FR-014` | Multi-file queue & folder sharing | Iter 4 | `fileTransfer.ts`, `ZipStream` | `batchQueue.test.ts`, `ZipStreamFolderTest.kt` |
| `FR-020`–`FR-021` | Text/link/code & clipboard sharing | Iter 1–2 | `WebSocketHub.kt`, `TextSharePanel.tsx` | `HttpServerMvpTest.kt`, `web-mvp.e2e.test.ts` |
| `FR-030`–`FR-031` | Progress, cancel, retry | Iter 2 | `fileTransfer.ts`, `TransferProgress.tsx` | `fileTransfer.test.ts`, `CancelTransferTest.kt` |
| `FR-032`–`FR-033` | History & resumable transfers | Iter 4 | `transferStorePort.ts`, `HttpServerEngine.kt` | `historyStore.test.ts`, `ResumeServerTest.kt` |
| `FR-040`–`FR-042` | mDNS, UDP fallback, client isolation hint | Iter 3 | `discovery.ts`, `DiscoveryManager.kt`, `nearby.tsx` | `discovery.test.ts`, `DiscoveryCodecTest.kt` |
| `FR-050` | Path traversal & filename sanitization | Iter 1 | `PathSanitizer.kt`, `security.ts` | `PathSanitizerTest.kt` |
| `FR-051`–`FR-053` | PIN/QR auth, approval, CSRF/integrity | Iter 5 | `security.ts`, `AuthFilter`, `settings.tsx` | `security.test.ts`, `approvalFlow.test.ts`, `AuthFilterTest.kt` |
| `NFR-001`–`NFR-008` | Offline, O(1) RAM, speed, background, quality | All | Cross-cutting | CI Quality Gates & `StreamingMemoryTest.kt` |

---

## 12. Risks, Constraints & Mitigations

| Risk / Constraint | Impact | Mitigation Built into Architecture |
|---|---|---|
| **Android Background Kill / Doze Mode** | OS suspends socket server or Wi-Fi mid-transfer | Run embedded server inside `TransferForegroundService` (`dataSync` / `connectedDevice` foreground service type) with `WifiLock` & `WakeLock` acquired only during active sharing/transfers (`FR-032`, Iter 4). |
| **Android Scoped Storage / SAF Restrictions** | Direct `java.io.File` paths fail on Android 11+ external folders | Stream via `ContentResolver.openInputStream` / `openOutputStream` and `DocumentFile` / `MediaStore` URIs inside Kotlin native adapter. |
| **Wi-Fi AP / Client Isolation** | PC and phone on same public/college Wi-Fi cannot reach each other | Detect unreachable handshake / timeout from diagnostic guide and recommend switching to Android Mobile Hotspot (`FR-042`). |
| **OutOfMemoryError on Large Videos** | Buffering multipart upload or ZIP archive crashes app | Enforce streaming I/O with fixed `64 KB`–`256 KB` byte buffers, forbid `readBytes()` / `.arrayBuffer()` in lint & `StreamingMemoryTest.kt` (`NFR-002`). |
| **Browser Mixed-Content / Clipboard API Restrictions** | `navigator.clipboard` restricted on plain `http://<lan-ip>` in some browsers | Provide fallback `document.execCommand('copy')` / selectable text modal on HTTP and optional local TLS in Iter 5. |
| **Expo Go Compatibility** | Custom Kotlin HTTP/mDNS native module cannot run inside standard Expo Go | Use **Expo Development Builds (`expo-dev-client`)** from Iteration 1 onward while keeping UI/domain logic rapidly testable in `bun test`. |
