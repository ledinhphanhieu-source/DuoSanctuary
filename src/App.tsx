import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { ChatComposer } from './components/Composer/ChatComposer';
import { ChatStream } from './components/ChatStream/ChatStream';
import { SanctuaryHeader } from './components/Header/SanctuaryHeader';
import { SecurityModal } from './components/SecurityModal/SecurityModal';
import { UpdateBanner } from './components/Updater/UpdateBanner';
import { PinUnlockScreen } from './components/VaultGate/PinUnlockScreen';
import { VaultGate, type VaultUnlockSubmission } from './components/VaultGate/VaultGate';
import { VideoStage } from './components/VideoStage/VideoStage';
import {
  base64ToBytes,
  bufferToBase64,
  createRandomId,
  deriveRoomKeys,
  sha256Hex,
  type DerivedRoomKeys,
} from './crypto/e2ee';
import { P2PSession } from './network/p2pSession';
import type {
  CallState,
  ChatMessage,
  ConnectionPhase,
  FileTransferProgress,
  SessionConfig,
} from './network/types';
import type { ChatMessagePayload, ReplyReference, SelfDestructSeconds } from './shared/protocol';
import { EncryptedVault } from './storage/encryptedVault';
import {
  clearSavedPairing,
  isPairingPinProtected,
  savePairing,
  tryAutoLoadPairing,
  unlockPairingWithPin,
} from './storage/pairingStore';
import {
  applyWebUpdate,
  checkForGithubUpdate,
  isAutoUpdateEnabled,
  setAutoUpdateEnabled,
  type OtaProgressEvent,
  type UpdateCheckResult,
} from './updater/githubUpdater';

const MAX_RELAY_FILE_CUSTOM_BYTES = 12 * 1024 * 1024; // 12 MB for private server
const MAX_RELAY_FILE_CLOUD_BYTES = 700 * 1024; // 700 KB for public MQTT-WSS relay fallback

const IDLE_CALL_STATE: CallState = {
  status: 'idle',
  callId: null,
  isVideo: true,
  isMuted: false,
  isCameraOff: false,
  isScreenSharing: false,
  startedAt: null,
  error: null,
};

function messagePreview(msg: ChatMessage): string {
  if (msg.text) {
    return msg.text.length > 60 ? `${msg.text.slice(0, 60)}...` : msg.text;
  }
  if (msg.attachment?.isVoiceNote) {
    return 'Tin nhắn thoại';
  }
  if (msg.attachment) {
    return `Tệp: ${msg.attachment.name}`;
  }
  return '';
}

function hydrateAttachmentUrl(msg: ChatMessage, trackedUrls: Set<string>): ChatMessage {
  if (msg.objectUrl || !msg.attachment?.dataBase64) {
    return msg;
  }
  const bytes = base64ToBytes(msg.attachment.dataBase64);
  const blob = new Blob([bytes], { type: msg.attachment.mimeType || 'application/octet-stream' });
  const objectUrl = URL.createObjectURL(blob);
  trackedUrls.add(objectUrl);
  return { ...msg, objectUrl };
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [pinLocked, setPinLocked] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinEnabled, setPinEnabled] = useState(false);

  const [config, setConfig] = useState<SessionConfig | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [toastError, setToastError] = useState<string | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [phase, setPhase] = useState<ConnectionPhase>('disconnected');
  const [partnerName, setPartnerName] = useState<string | null>(null);
  const [safetyFingerprint, setSafetyFingerprint] = useState<string[] | null>(null);
  const [partnerTyping, setPartnerTyping] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [transfers, setTransfers] = useState<Record<string, FileTransferProgress>>({});
  const [replyTo, setReplyTo] = useState<ReplyReference | null>(null);
  const [defaultTimer, setDefaultTimer] = useState<SelfDestructSeconds>(0);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [callState, setCallState] = useState<CallState>(IDLE_CALL_STATE);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [videoCompact, setVideoCompact] = useState(false);

  const [autoUpdateEnabled, setAutoUpdateEnabledState] = useState<boolean>(() =>
    isAutoUpdateEnabled()
  );
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [otaProgress, setOtaProgress] = useState<OtaProgressEvent | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  const sessionRef = useRef<P2PSession | null>(null);
  const keysRef = useRef<DerivedRoomKeys | null>(null);
  const vaultRef = useRef<EncryptedVault | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const dragCounterRef = useRef(0);
  const messagesRef = useRef<ChatMessage[]>([]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const handleCheckUpdate = useCallback(async (forceShowBanner = true) => {
    setCheckingUpdate(true);
    try {
      const result = await checkForGithubUpdate();
      setUpdateResult(result);
      if (forceShowBanner && result.hasUpdate) {
        setUpdateDismissed(false);
      }
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  const handleStartUpdate = useCallback(() => {
    const latest = updateResult?.latest;
    if (!latest) return;
    if (window.DuoNative?.startOtaUpdate) {
      setOtaProgress({
        status: 'downloading',
        progress: 0,
        message: 'Đang khởi tạo tải từ GitHub...',
      });
      window.DuoNative.startOtaUpdate(latest.apkUrl, latest.sha256 ?? '');
      return;
    }
    void applyWebUpdate();
  }, [updateResult]);

  const handleToggleAutoUpdate = useCallback((enabled: boolean) => {
    setAutoUpdateEnabled(enabled);
    setAutoUpdateEnabledState(enabled);
  }, []);

  useEffect(() => {
    window.__onDuoOtaProgress = (event) => {
      setOtaProgress(event);
    };
    return () => {
      delete window.__onDuoOtaProgress;
    };
  }, []);

  useEffect(() => {
    if (!autoUpdateEnabled) {
      return;
    }
    const timer = window.setTimeout(() => {
      void handleCheckUpdate(true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [autoUpdateEnabled, handleCheckUpdate]);

  useEffect(() => {
    if (!toastError) {
      return;
    }
    const t = window.setTimeout(() => setToastError(null), 5000);
    return () => window.clearTimeout(t);
  }, [toastError]);

  // Self-destruct reaper & live countdown tick
  useEffect(() => {
    if (!config) {
      return;
    }
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setMessages((prev) => {
        const expired = prev.filter((m) => m.expiresAt && m.expiresAt <= now);
        if (expired.length === 0) {
          return prev;
        }
        for (const msg of expired) {
          if (msg.objectUrl) {
            URL.revokeObjectURL(msg.objectUrl);
            objectUrlsRef.current.delete(msg.objectUrl);
          }
          void vaultRef.current?.deleteMessage(msg.id);
        }
        return prev.filter((m) => !m.expiresAt || m.expiresAt > now);
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [config]);

  // Clean unmount teardown
  useEffect(() => {
    return () => {
      sessionRef.current?.destroy();
      vaultRef.current?.close();
      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current.clear();
    };
  }, []);

  const persistMessage = useCallback(async (msg: ChatMessage) => {
    const keys = keysRef.current;
    const vault = vaultRef.current;
    if (!keys || !vault) {
      return;
    }
    if (msg.attachment?.dataBase64 && msg.attachment.size > 4 * 1024 * 1024) {
      const lighter: ChatMessage = {
        ...msg,
        attachment: { ...msg.attachment, dataBase64: undefined },
      };
      await vault.saveMessage(keys.roomHash, keys.storageKey, lighter);
      return;
    }
    await vault.saveMessage(keys.roomHash, keys.storageKey, msg);
  }, []);

  const handleIncomingChat = useCallback(
    (payload: ChatMessagePayload) => {
      let objectUrl: string | undefined;
      if (payload.attachment?.dataBase64) {
        const bytes = base64ToBytes(payload.attachment.dataBase64);
        const blob = new Blob([bytes], { type: payload.attachment.mimeType });
        objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);
      }

      const incoming: ChatMessage = {
        id: payload.id,
        senderId: payload.senderId,
        senderName: payload.senderName,
        isMine: false,
        text: payload.text,
        attachment: payload.attachment
          ? {
              name: payload.attachment.name,
              mimeType: payload.attachment.mimeType,
              size: payload.attachment.size,
              sha256: payload.attachment.sha256,
              durationSec: payload.attachment.durationSec,
              isVoiceNote: payload.attachment.isVoiceNote,
              isP2p: false,
              dataBase64: payload.attachment.dataBase64,
            }
          : undefined,
        objectUrl,
        timestamp: payload.timestamp,
        expiresAt: payload.expiresAt,
        replyTo: payload.replyTo,
        reactions: [],
        status: 'read',
      };

      setMessages((prev) => {
        if (prev.some((m) => m.id === incoming.id)) {
          return prev;
        }
        return [...prev, incoming];
      });

      void persistMessage(incoming);
      void sessionRef.current?.sendReadReceipt([incoming.id]);
    },
    [persistMessage]
  );

  const openSession = useCallback(
    async (nextConfig: SessionConfig) => {
      const derived = await deriveRoomKeys(nextConfig.passphrase);
      const vault = new EncryptedVault(nextConfig.storageMode);
      const loaded = await vault.loadMessages(derived.roomHash, derived.storageKey);
      const hydrated = loaded.map((item) => hydrateAttachmentUrl(item, objectUrlsRef.current));

      keysRef.current = derived;
      vaultRef.current = vault;
      messagesRef.current = hydrated;
      setMessages(hydrated);
      setDefaultTimer(nextConfig.defaultTimer);
      setPinEnabled(isPairingPinProtected());
      setPinLocked(false);
      setConfig(nextConfig);

      const maxCloudSyncBytes = 650 * 1024;

      const session = new P2PSession(
        derived,
        nextConfig.nickname,
        nextConfig.networkMode,
        {
          relayMode: nextConfig.relayMode,
          customServerUrl: nextConfig.customServerUrl,
          getUnsentMessages: () =>
            messagesRef.current
              .filter(
                (m) =>
                  m.isMine &&
                  m.status === 'sent' &&
                  !m.transferId &&
                  (!m.attachment ||
                    (m.attachment.dataBase64 !== undefined &&
                      (nextConfig.relayMode === 'custom-server' ||
                        m.attachment.size <= maxCloudSyncBytes)))
              )
              .map<ChatMessagePayload>((m) => ({
                id: m.id,
                senderId: m.senderId,
                senderName: m.senderName,
                text: m.text,
                timestamp: m.timestamp,
                expiresAt: m.expiresAt,
                replyTo: m.replyTo,
                attachment: m.attachment?.dataBase64
                  ? {
                      name: m.attachment.name,
                      mimeType: m.attachment.mimeType,
                      size: m.attachment.size,
                      dataBase64: m.attachment.dataBase64,
                      sha256: m.attachment.sha256 ?? '',
                      durationSec: m.attachment.durationSec,
                      isVoiceNote: m.attachment.isVoiceNote,
                    }
                  : undefined,
              })),
        },
        {
          onPhaseChange: (nextPhase) => {
            setPhase(nextPhase);
            if (nextPhase === 'room-full') {
              setToastError('Phòng này đã đủ 2/2 người và bị khóa cứng. Không ai thứ 3 có thể tham gia.');
            }
          },
          onPartnerIdentity: setPartnerName,
          onSafetyFingerprint: setSafetyFingerprint,
          onChatMessage: handleIncomingChat,
          onReaction: (messageId, emoji, senderName) => {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== messageId) return m;
                const updated: ChatMessage = {
                  ...m,
                  reactions: [...m.reactions, { emoji, senderName }],
                };
                void persistMessage(updated);
                return updated;
              })
            );
          },
          onReadReceipt: (ids) => {
            const set = new Set(ids);
            setMessages((prev) =>
              prev.map((m) => {
                if (!set.has(m.id)) return m;
                const updated: ChatMessage = { ...m, status: 'read' };
                void persistMessage(updated);
                return updated;
              })
            );
          },
          onDeleteMessage: (messageId) => {
            setMessages((prev) => {
              const target = prev.find((m) => m.id === messageId);
              if (target?.objectUrl) {
                URL.revokeObjectURL(target.objectUrl);
                objectUrlsRef.current.delete(target.objectUrl);
              }
              return prev.filter((m) => m.id !== messageId);
            });
            void vaultRef.current?.deleteMessage(messageId);
          },
          onPartnerTyping: setPartnerTyping,
          onFileProgress: (progress) => {
            setTransfers((prev) => ({ ...prev, [progress.transferId]: progress }));
          },
          onFileOffer: (offer) => {
            const incomingFileMsg: ChatMessage = {
              id: offer.transferId,
              transferId: offer.transferId,
              senderId: offer.senderId,
              senderName: offer.senderName,
              isMine: false,
              attachment: {
                transferId: offer.transferId,
                name: offer.name,
                mimeType: offer.mimeType,
                size: offer.size,
                isP2p: true,
              },
              timestamp: offer.timestamp,
              expiresAt: offer.expiresAt,
              replyTo: offer.replyTo,
              reactions: [],
              status: 'read',
            };
            setMessages((prev) => [...prev, incomingFileMsg]);
          },
          onFileCompleted: (transferId, objectUrl, sha256, verified) => {
            objectUrlsRef.current.add(objectUrl);
            setMessages((prev) =>
              prev.map((m) => {
                if (m.transferId !== transferId) return m;
                return {
                  ...m,
                  objectUrl,
                  attachment: m.attachment
                    ? { ...m.attachment, sha256: verified ? sha256 : undefined }
                    : undefined,
                };
              })
            );
          },
          onFileCancelled: (transferId) => {
            setTransfers((prev) => {
              const existing = prev[transferId];
              if (!existing) return prev;
              return { ...prev, [transferId]: { ...existing, status: 'cancelled' } };
            });
          },
          onCallStateChange: (nextCall) => {
            setCallState(nextCall);
            if (nextCall.status === 'idle') {
              setVideoCompact(false);
            }
          },
          onLocalStream: setLocalStream,
          onRemoteStream: setRemoteStream,
          onError: setToastError,
        }
      );

      sessionRef.current = session;
      await session.start();
    },
    [handleIncomingChat, persistMessage]
  );

  // Auto-open on launch when device pairing is remembered!
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const saved = await tryAutoLoadPairing();
        if (!active) return;
        if (saved.kind === 'pin-locked') {
          setPinLocked(true);
          setPinEnabled(true);
        } else if (saved.kind === 'auto') {
          await openSession(saved.config);
        }
      } catch {
        // Show VaultGate cleanly on any unexpected restore failure.
      } finally {
        if (active) {
          setBooting(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [openSession]);

  const handleGateUnlock = async (submission: VaultUnlockSubmission) => {
    setIsUnlocking(true);
    setGateError(null);
    try {
      await openSession(submission.config);
      if (submission.rememberDevice) {
        await savePairing(submission.config, submission.quickPin);
        setPinEnabled(Boolean(submission.quickPin));
      } else {
        await clearSavedPairing();
        setPinEnabled(false);
      }
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Không thể mở phòng mã hóa.');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handlePinSubmit = async (pin: string) => {
    setIsUnlocking(true);
    setPinError(null);
    try {
      const unlockedConfig = await unlockPairingWithPin(pin);
      await openSession(unlockedConfig);
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Mã PIN không đúng');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleSavePinSetting = async (pin: string | null) => {
    if (!config) return;
    await savePairing(config, pin ?? undefined);
    setPinEnabled(pin !== null && pin.length === 4);
  };

  const teardownSessionState = () => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.clear();
    keysRef.current = null;
    messagesRef.current = [];
    setMessages([]);
    setTransfers({});
    setReplyTo(null);
    setPartnerName(null);
    setSafetyFingerprint(null);
    setPartnerTyping(false);
    setCallState(IDLE_CALL_STATE);
    setLocalStream(null);
    setRemoteStream(null);
    setSecurityOpen(false);
    setPhase('disconnected');
    setConfig(null);
  };

  const handlePanicWipe = async () => {
    teardownSessionState();
    await clearSavedPairing();
    if (vaultRef.current) {
      await vaultRef.current.wipeAll();
      vaultRef.current = null;
    }
    setPinLocked(false);
    setPinEnabled(false);
  };

  const handleUnpairOnly = async () => {
    teardownSessionState();
    await clearSavedPairing();
    vaultRef.current?.close();
    vaultRef.current = null;
    setPinLocked(false);
    setPinEnabled(false);
  };

  const buildExpiresAt = (): number | undefined =>
    defaultTimer > 0 ? Date.now() + defaultTimer * 1000 : undefined;

  const handleSendText = async (text: string) => {
    const session = sessionRef.current;
    if (!session || !config) return;

    const payload: ChatMessagePayload = {
      id: createRandomId(),
      senderId: session.peerId,
      senderName: config.nickname,
      text,
      timestamp: Date.now(),
      expiresAt: buildExpiresAt(),
      replyTo: replyTo ?? undefined,
    };

    const localMsg: ChatMessage = {
      id: payload.id,
      senderId: payload.senderId,
      senderName: payload.senderName,
      text: payload.text,
      timestamp: payload.timestamp,
      expiresAt: payload.expiresAt,
      replyTo: payload.replyTo,
      isMine: true,
      reactions: [],
      status: 'sent',
    };

    setMessages((prev) => [...prev, localMsg]);
    setReplyTo(null);
    void persistMessage(localMsg);
    await session.sendChatMessage(payload);
  };

  const sendInlineFallbackFile = async (
    file: File,
    opts: { isVoiceNote?: boolean; durationSec?: number } = {}
  ) => {
    const session = sessionRef.current;
    if (!session || !config) return;
    const maxInline =
      config.relayMode === 'custom-server'
        ? MAX_RELAY_FILE_CUSTOM_BYTES
        : MAX_RELAY_FILE_CLOUD_BYTES;

    if (file.size > maxInline) {
      setToastError(
        config.relayMode === 'cloud-247'
          ? 'File lớn hơn 700 KB sẽ gửi trực tiếp P2P không giới hạn. Hãy đợi cả hai cùng mở app (chấm xanh P2P) rồi gửi lại!'
          : 'File lớn hơn 12 MB cần kênh P2P trực tiếp. Hãy đợi trạng thái "P2P Trực Tiếp" (xanh lá) để gửi không giới hạn.'
      );
      return;
    }

    const buffer = await file.arrayBuffer();
    const sha256 = await sha256Hex(buffer);
    const dataBase64 = bufferToBase64(buffer);
    const objectUrl = URL.createObjectURL(file);
    objectUrlsRef.current.add(objectUrl);

    const payload: ChatMessagePayload = {
      id: createRandomId(),
      senderId: session.peerId,
      senderName: config.nickname,
      timestamp: Date.now(),
      expiresAt: buildExpiresAt(),
      replyTo: replyTo ?? undefined,
      attachment: {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataBase64,
        sha256,
        durationSec: opts.durationSec,
        isVoiceNote: opts.isVoiceNote,
      },
    };

    const localMsg: ChatMessage = {
      id: payload.id,
      senderId: payload.senderId,
      senderName: payload.senderName,
      isMine: true,
      objectUrl,
      attachment: {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        sha256,
        durationSec: opts.durationSec,
        isVoiceNote: opts.isVoiceNote,
        isP2p: false,
        dataBase64,
      },
      timestamp: payload.timestamp,
      expiresAt: payload.expiresAt,
      replyTo: payload.replyTo,
      reactions: [],
      status: 'sent',
    };

    setMessages((prev) => [...prev, localMsg]);
    setReplyTo(null);
    void persistMessage(localMsg);
    await session.sendChatMessage(payload);
  };

  const handleSendFiles = async (files: File[]) => {
    const session = sessionRef.current;
    if (!session || !config) return;

    const p2pReady = session.isDataChannelOpen() || (session.isPartnerOnline() && (await session.waitForDataChannel(4500)));

    for (const file of files) {
      if (p2pReady && session.isDataChannelOpen()) {
        const transferId = createRandomId();
        const expiresAt = buildExpiresAt();
        const localUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(localUrl);

        const outgoingMsg: ChatMessage = {
          id: transferId,
          transferId,
          senderId: session.peerId,
          senderName: config.nickname,
          isMine: true,
          objectUrl: localUrl,
          attachment: {
            transferId,
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
            isP2p: true,
          },
          timestamp: Date.now(),
          expiresAt,
          replyTo: replyTo ?? undefined,
          reactions: [],
          status: 'sent',
        };
        setMessages((prev) => [...prev, outgoingMsg]);
        setReplyTo(null);

        session
          .sendP2PFile(file, { transferId, expiresAt, replyTo: outgoingMsg.replyTo })
          .catch(() => {
            // Error progress already reported via onFileProgress.
          });
      } else {
        await sendInlineFallbackFile(file);
      }
    }
  };

  const handleSendVoice = async (blob: Blob, durationSec: number) => {
    const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
    const file = new File([blob], `voice-${Date.now()}.${ext}`, {
      type: blob.type || 'audio/webm',
    });
    await sendInlineFallbackFile(file, { isVoiceNote: true, durationSec });
  };

  const handleReact = (messageId: string, emoji: string) => {
    if (!config || !sessionRef.current) return;
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const updated: ChatMessage = {
          ...m,
          reactions: [...m.reactions, { emoji, senderName: config.nickname }],
        };
        void persistMessage(updated);
        return updated;
      })
    );
    void sessionRef.current.sendReaction(messageId, emoji);
  };

  const handleDelete = (messageId: string) => {
    setMessages((prev) => {
      const target = prev.find((m) => m.id === messageId);
      if (target?.objectUrl) {
        URL.revokeObjectURL(target.objectUrl);
        objectUrlsRef.current.delete(target.objectUrl);
      }
      return prev.filter((m) => m.id !== messageId);
    });
    void vaultRef.current?.deleteMessage(messageId);
    void sessionRef.current?.sendDeleteMessage(messageId);
  };

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingFile(true);
    }
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      void handleSendFiles(files);
    }
  };

  if (booting) {
    return (
      <main className="gate-shell">
        <div style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
          <img src="/icon.svg" alt="Duo Sanctuary" width={56} height={56} />
          <p style={{ marginTop: '0.75rem', fontSize: '0.9rem' }}>Đang mở phòng riêng tư...</p>
        </div>
      </main>
    );
  }

  if (pinLocked && !config) {
    return (
      <div className="app-shell">
        <UpdateBanner
          updateResult={updateResult}
          otaProgress={otaProgress}
          dismissed={updateDismissed}
          onStartUpdate={handleStartUpdate}
          onDismiss={() => setUpdateDismissed(true)}
        />
        <PinUnlockScreen
          isUnlocking={isUnlocking}
          errorMessage={pinError}
          onSubmitPin={(pin) => void handlePinSubmit(pin)}
          onResetPairing={() => void handlePanicWipe()}
        />
      </div>
    );
  }

  if (!config) {
    return (
      <div className="app-shell">
        <UpdateBanner
          updateResult={updateResult}
          otaProgress={otaProgress}
          dismissed={updateDismissed}
          onStartUpdate={handleStartUpdate}
          onDismiss={() => setUpdateDismissed(true)}
        />
        <VaultGate
          isUnlocking={isUnlocking}
          errorMessage={gateError}
          onUnlock={(submission) => void handleGateUnlock(submission)}
        />
      </div>
    );
  }

  const callActive = callState.status === 'outgoing' || callState.status === 'connected';
  const showSideCall = callActive && !videoCompact;

  return (
    <div
      className="app-shell"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <SanctuaryHeader
        partnerName={partnerName}
        phase={phase}
        safetyFingerprint={safetyFingerprint}
        theme={theme}
        callActive={callState.status !== 'idle'}
        onVoiceCall={() => void sessionRef.current?.startCall(false)}
        onVideoCall={() => void sessionRef.current?.startCall(true)}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        onOpenSecurity={() => setSecurityOpen(true)}
        onPanicWipe={() => void handlePanicWipe()}
      />

      <UpdateBanner
        updateResult={updateResult}
        otaProgress={otaProgress}
        dismissed={updateDismissed}
        onStartUpdate={handleStartUpdate}
        onDismiss={() => setUpdateDismissed(true)}
      />

      {toastError && (
        <div
          className="alert-banner alert-warn"
          role="alert"
          style={{ borderRadius: 0, borderLeft: 'none', borderRight: 'none' }}
        >
          <span>{toastError}</span>
          <button
            type="button"
            className="btn btn-icon"
            style={{ minWidth: 26, minHeight: 26, padding: 2 }}
            onClick={() => setToastError(null)}
            aria-label="Đóng thông báo"
          >
            ✕
          </button>
        </div>
      )}

      {callState.status === 'incoming' && (
        <VideoStage
          callState={callState}
          partnerName={partnerName}
          localStream={localStream}
          remoteStream={remoteStream}
          isCompact={false}
          onToggleCompact={() => setVideoCompact((v) => !v)}
          onAccept={(video) => void sessionRef.current?.acceptCall(video)}
          onReject={() => void sessionRef.current?.rejectCall()}
          onHangup={() => void sessionRef.current?.hangupCall()}
          onToggleMute={() => sessionRef.current?.toggleMute()}
          onToggleCamera={() => void sessionRef.current?.toggleCamera()}
          onSwitchCamera={() => void sessionRef.current?.switchCamera()}
          onToggleScreenShare={() => void sessionRef.current?.toggleScreenShare()}
        />
      )}

      <div className={`workspace-body ${showSideCall ? 'with-call-side' : ''}`}>
        {callActive && (
          <VideoStage
            callState={callState}
            partnerName={partnerName}
            localStream={localStream}
            remoteStream={remoteStream}
            isCompact={videoCompact}
            onToggleCompact={() => setVideoCompact((v) => !v)}
            onAccept={(video) => void sessionRef.current?.acceptCall(video)}
            onReject={() => void sessionRef.current?.rejectCall()}
            onHangup={() => void sessionRef.current?.hangupCall()}
            onToggleMute={() => sessionRef.current?.toggleMute()}
            onToggleCamera={() => void sessionRef.current?.toggleCamera()}
            onSwitchCamera={() => void sessionRef.current?.switchCamera()}
            onToggleScreenShare={() => void sessionRef.current?.toggleScreenShare()}
          />
        )}

        <main className="chat-panel">
          <ChatStream
            messages={messages}
            transfers={transfers}
            phase={phase}
            partnerName={partnerName}
            partnerTyping={partnerTyping}
            isDraggingFile={isDraggingFile}
            nowMs={nowMs}
            onReply={(msg) =>
              setReplyTo({
                id: msg.id,
                senderName: msg.senderName,
                preview: messagePreview(msg),
              })
            }
            onReact={handleReact}
            onDelete={handleDelete}
            onCancelTransfer={(transferId) => sessionRef.current?.cancelFileTransfer(transferId)}
            onOpenGuide={() => setSecurityOpen(true)}
          />

          <ChatComposer
            replyTo={replyTo}
            defaultTimer={defaultTimer}
            onChangeTimer={setDefaultTimer}
            onClearReply={() => setReplyTo(null)}
            onSendText={(text) => void handleSendText(text)}
            onSendFiles={(files) => void handleSendFiles(files)}
            onSendVoice={(blob, durationSec) => void handleSendVoice(blob, durationSec)}
            onTypingChange={(typing) => void sessionRef.current?.sendTyping(typing)}
            onError={setToastError}
          />
        </main>
      </div>

      <SecurityModal
        isOpen={securityOpen}
        roomHashPrefix={keysRef.current?.roomHash.slice(0, 16) ?? ''}
        passphrase={config.passphrase}
        safetyFingerprint={safetyFingerprint}
        storageMode={config.storageMode}
        networkMode={config.networkMode}
        relayMode={config.relayMode}
        pinEnabled={pinEnabled}
        updateResult={updateResult}
        otaProgress={otaProgress}
        checkingUpdate={checkingUpdate}
        autoUpdateEnabled={autoUpdateEnabled}
        onToggleAutoUpdate={handleToggleAutoUpdate}
        onCheckUpdate={() => void handleCheckUpdate(true)}
        onStartUpdate={handleStartUpdate}
        onSavePin={handleSavePinSetting}
        onUnpair={() => void handleUnpairOnly()}
        onClose={() => setSecurityOpen(false)}
      />
    </div>
  );
}
