import { usePreferences } from "../components/Preferences";
import { MonitorUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  Room,
  RoomEvent,
  Track,
  type LocalParticipant,
  type RemoteParticipant,
} from 'livekit-client';
import { Mic, MicOff, Phone, PhoneOff, Users, Video, VideoOff } from 'lucide-react';
import type { ActiveCallSession, IncomingCallEvent } from '../types';

interface ParticipantTileData {
  identity: string;
  name: string;
  isLocal: boolean;
  videoTrack?: MediaStreamTrack;
  screenTrack?: MediaStreamTrack;
  audioTrack?: MediaStreamTrack;
  micMuted: boolean;
  camMuted: boolean;
}

function playRingtoneLoop(): () => void {
  let stopped = false;
  let ctx: AudioContext | null = null;

  const beep = () => {
    if (stopped) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!ctx) ctx = new AudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.14);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.46);
    } catch {
      // Browser autoplay policy before interaction
    }
  };

  beep();
  const timer = window.setInterval(beep, 1800);

  return () => {
    stopped = true;
    window.clearInterval(timer);
    if (ctx) void ctx.close().catch(() => {});
  };
}

function VideoElement({ track, muted, contain = false }: { track?: MediaStreamTrack; muted: boolean; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    el.srcObject = new MediaStream([track]);
    return () => {
      el.srcObject = null;
    };
  }, [track]);

  if (!track) return null;
  return <video ref={ref} autoPlay playsInline muted={muted} className={contain ? "w-full h-full object-contain" : "w-full h-full object-cover"} />;
}

function AudioElement({ track }: { track?: MediaStreamTrack }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    el.srcObject = new MediaStream([track]);
    return () => {
      el.srcObject = null;
    };
  }, [track]);

  if (!track) return null;
  return <audio ref={ref} autoPlay playsInline />;
}

export function IncomingCallBanner({
  incoming,
  onAccept,
  onDecline,
}: {
  incoming: IncomingCallEvent;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { t } = usePreferences();
  const [secondsLeft, setSecondsLeft] = useState(30);

  useEffect(() => {
    const stopRing = playRingtoneLoop();
    const update = () => {
      const rem = Math.max(
        0,
        Math.ceil((new Date(incoming.ringExpiresAt).getTime() - Date.now()) / 1000),
      );
      setSecondsLeft(rem);
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => {
      stopRing();
      window.clearInterval(timer);
    };
  }, [incoming.callId, incoming.ringExpiresAt]);

  return (
    <div className="fixed bottom-5 right-5 z-50 w-80 bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs text-hen-100 font-medium">
            {incoming.callType === 'video' ? t("Cuộc gọi video đến") : t("Cuộc gọi thoại đến")} ({secondsLeft}s)
          </p>
          <p className="text-base font-semibold mt-0.5">{incoming.initiatorName}</p>
          {incoming.conversationTitle && (
            <p className="text-xs text-slate-300">{t("Nhóm:")} {incoming.conversationTitle}</p>
          )}
        </div>
        <div className="w-10 h-10 rounded-full bg-hen-600/30 text-hen-100 flex items-center justify-center animate-pulse">
          {incoming.callType === 'video' ? <Video className="w-5 h-5" /> : <Phone className="w-5 h-5" />}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onDecline}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-sm font-medium transition"
        >
          <PhoneOff className="w-4 h-4" />
          {t("Từ chối")}
        </button>
        <button
          type="button"
          onClick={onAccept}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-sm font-medium transition"
        >
          <Phone className="w-4 h-4" />
          {t("Tham gia")}
        </button>
      </div>
    </div>
  );
}

export function ActiveCallModal({
  session,
  onLeave,
}: {
  session: ActiveCallSession;
  onLeave: () => void;
}) {
  const { t } = usePreferences();
  const roomRef = useRef<Room | null>(null);
  const [tiles, setTiles] = useState<ParticipantTileData[]>([]);
  const canCapture = typeof navigator.mediaDevices?.getUserMedia === 'function';
  const [micEnabled, setMicEnabled] = useState(false);
  const [camEnabled, setCamEnabled] = useState(false);
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'error'>('connecting');
  const [quality, setQuality] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceMenu, setDeviceMenu] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);

  useEffect(() => {
    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;
    let disposed = false;

    const extractTile = (p: LocalParticipant | RemoteParticipant, isLocal: boolean): ParticipantTileData => {
      const videoPub = p.getTrackPublication(Track.Source.Camera);
      const audioPub = p.getTrackPublication(Track.Source.Microphone);
      const screenPub = p.getTrackPublication(Track.Source.ScreenShare);
      return {
        identity: p.identity,
        name: p.name || p.identity.slice(0, 8),
        isLocal,
        videoTrack: videoPub?.track?.mediaStreamTrack,
        screenTrack: screenPub?.isMuted ? undefined : screenPub?.track?.mediaStreamTrack,
        audioTrack: isLocal ? undefined : audioPub?.track?.mediaStreamTrack,
        micMuted: audioPub ? audioPub.isMuted : true,
        camMuted: videoPub ? videoPub.isMuted : true,
      };
    };

    const syncParticipants = () => {
      if (disposed) return;
      const list: ParticipantTileData[] = [extractTile(room.localParticipant, true)];
      for (const remote of room.remoteParticipants.values()) {
        list.push(extractTile(remote, false));
      }
      setTiles(list);
      setSharing(room.localParticipant.isScreenShareEnabled);
      setMicEnabled(room.localParticipant.isMicrophoneEnabled);
      setCamEnabled(room.localParticipant.isCameraEnabled);
    };

    room.on(RoomEvent.ParticipantConnected, syncParticipants);
    room.on(RoomEvent.ParticipantDisconnected, syncParticipants);
    room.on(RoomEvent.TrackSubscribed, syncParticipants);
    room.on(RoomEvent.TrackUnsubscribed, syncParticipants);
    room.on(RoomEvent.LocalTrackPublished, syncParticipants);
    room.on(RoomEvent.LocalTrackUnpublished, syncParticipants);
    room.on(RoomEvent.TrackMuted, syncParticipants);
    room.on(RoomEvent.TrackUnmuted, syncParticipants);
    room.on(RoomEvent.ConnectionQualityChanged, (value, participant) => {
      if (participant === room.localParticipant && !disposed) setQuality(value);
    });
    room.on(RoomEvent.Reconnecting, () => setConnState('reconnecting'));
    room.on(RoomEvent.Reconnected, () => setConnState('connected'));
    const handleDisconnected = () => {
      if (!disposed) onLeave();
    };
    room.on(RoomEvent.Disconnected, handleDisconnected);

    (async () => {
      try {
        await room.connect(session.livekitUrl, session.token);
        if (disposed) return;
        setConnState('connected');
        if (!canCapture) { syncParticipants(); return; }
        try {
          await room.localParticipant.setMicrophoneEnabled(true);
        } catch (err) {
          if (disposed) return;
          setMicEnabled(false);
          setDeviceNotice(mapMediaDeviceError(err));
        }
        if (disposed) return;
        if (session.callType === 'video') {
          try {
            await room.localParticipant.setCameraEnabled(true);
          } catch (err) {
            if (disposed) return;
            setCamEnabled(false);
            setDeviceNotice(mapMediaDeviceError(err));
          }
        }
        syncParticipants();
      } catch (err) {
        if (disposed) return;
        setConnState('error');
        setDeviceNotice(
          err instanceof Error
            ? `Không kết nối được phòng gọi LiveKit: ${err.message}`
            : 'Không kết nối được phòng gọi.',
        );
      }
    })();

    return () => {
      disposed = true;
      room.off(RoomEvent.Disconnected, handleDisconnected);
      void room.disconnect();
      roomRef.current = null;
    };
  }, [session.callId, session.livekitUrl, session.token, session.callType, onLeave, canCapture]);

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    const next = !micEnabled;
    try {
      await room.localParticipant.setMicrophoneEnabled(next);
      setMicEnabled(next);
      setDeviceNotice(null);
    } catch (err) {
      setDeviceNotice(mapMediaDeviceError(err));
    }
  }

  async function toggleCam() {
    const room = roomRef.current;
    if (!room) return;
    const next = !camEnabled;
    try {
      await room.localParticipant.setCameraEnabled(next);
      setCamEnabled(next);
      setDeviceNotice(null);
    } catch (err) {
      setDeviceNotice(mapMediaDeviceError(err));
    }
  }

  async function showDevices() {
    if (deviceMenu) { setDeviceMenu(false); return; }
    try {
      const available = await Room.getLocalDevices(undefined, false);
      setDevices(available.filter((device) => device.deviceId && (device.kind === "audioinput" || device.kind === "videoinput")));
      setDeviceMenu(true);
    } catch (err) { setDeviceNotice(mapMediaDeviceError(err)); }
  }

  async function chooseDevice(kind: "audioinput" | "videoinput", deviceId: string) {
    if (!deviceId || !roomRef.current) return;
    try {
      const switched = await roomRef.current.switchActiveDevice(kind, deviceId);
      setDeviceNotice(switched ? null : "Không thể chuyển sang thiết bị này.");
    } catch (err) { setDeviceNotice(mapMediaDeviceError(err)); }
  }

  async function toggleScreenShare() {
    const room = roomRef.current;
    if (!room || shareBusy) return;
    setShareBusy(true);
    try {
      await room.localParticipant.setScreenShareEnabled(!room.localParticipant.isScreenShareEnabled);
      setDeviceNotice(null);
    } catch (err) {
      if ((err as { name?: string })?.name !== "NotAllowedError") {
        setDeviceNotice("Không thể chia sẻ màn hình. Hãy kiểm tra quyền của trình duyệt.");
      }
    } finally {
      setShareBusy(false);
    }
  }

  const gridCols =
    tiles.length <= 1
      ? 'grid-cols-1'
      : tiles.length <= 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : tiles.length <= 4
          ? 'grid-cols-2'
          : 'grid-cols-2 sm:grid-cols-3';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/95 text-white flex flex-col">
      <header className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
          <span className="text-sm font-medium">
            {connState === 'connecting' && t("Đang kết nối cuộc gọi...")}
            {connState === 'connected' && t("Đang trong cuộc gọi")}
            {connState === 'connected' && (quality === 'poor' || quality === 'lost') && t(" · Kết nối yếu")}
            {connState === 'reconnecting' && t("Mất kết nối tạm thời, đang thử nối lại...")}
            {connState === 'error' && t("Lỗi kết nối cuộc gọi")}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-slate-300 bg-slate-800 px-2.5 py-1 rounded-full">
          <Users className="w-3.5 h-3.5" />
          <span>{tiles.length}{t("/6 người")}</span>
        </div>
      </header>

      {!canCapture && (
        <p role="status" className="mx-4 mt-3 rounded-xl border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 text-sm text-amber-100">
          {t(window.isSecureContext ? "Trình duyệt này không hỗ trợ camera hoặc micro." : "Mở Hẹn qua HTTPS để bật camera và micro trên thiết bị này.")}
        </p>
      )}
      {deviceNotice && (
        <div className="mx-4 mt-3 rounded-xl bg-amber-500/20 border border-amber-400/40 px-3.5 py-2 text-xs text-amber-100">
          {deviceNotice}
        </div>
      )}

      <div className={`flex-1 p-4 grid ${gridCols} gap-3 overflow-y-auto`}>
        {tiles.map((tile) => (
          <div
            key={tile.identity}
            className="relative rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden flex items-center justify-center min-h-[180px]"
          >
            {tile.screenTrack ? (
              <VideoElement track={tile.screenTrack} muted contain />
            ) : tile.videoTrack && !tile.camMuted ? (
              <VideoElement track={tile.videoTrack} muted={tile.isLocal} />
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="w-16 h-16 rounded-full bg-hen-600/30 border border-hen-500/50 flex items-center justify-center text-xl font-bold text-hen-100">
                  {tile.name.slice(0, 1).toUpperCase()}
                </div>
                <span className="text-sm text-slate-300">{tile.name}</span>
              </div>
            )}
            {!tile.isLocal && <AudioElement track={tile.audioTrack} />}

            <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between">
              <span className="px-2.5 py-1 rounded-lg bg-black/55 text-xs font-medium">
                {tile.name} {tile.isLocal ? t("(Bạn)") : ''}
              </span>
              {tile.micMuted && (
                <span className="p-1.5 rounded-lg bg-rose-600/80">
                  <MicOff className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {deviceMenu && (
        <div className="flex flex-wrap justify-center gap-3 border-t border-slate-800 p-3">
          {(["audioinput", "videoinput"] as const).map((kind) => {
            const options = devices.filter((device) => device.kind === kind);
            const label = kind === "audioinput" ? "Micro" : "Camera";
            return <label key={kind} className="grid gap-1 text-xs">
              {label}
              <select defaultValue={roomRef.current?.getActiveDevice(kind) ?? ""} disabled={!options.length}
                className="max-w-52 rounded-lg bg-slate-800 px-2 py-1.5" onChange={(event) => void chooseDevice(kind, event.target.value)}>
                <option value="" disabled>{options.length ? t("Chọn thiết bị") : t("Chưa có thiết bị")}</option>
                {options.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || label + " " + (index + 1)}</option>)}
              </select>
            </label>;
          })}
        </div>
      )}
      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-slate-800 p-3 sm:gap-4">
        <button type="button" onClick={() => void showDevices()} disabled={!canCapture || connState !== "connected"}
          aria-expanded={deviceMenu} className="rounded-lg px-2 py-2 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50">{t("Thiết bị")}</button>
        <button
          type="button"
          onClick={toggleMic}
          disabled={!canCapture || connState !== "connected"}
          aria-pressed={micEnabled}
          title={micEnabled ? t("Tắt mic") : t("Bật mic")}
          className={`p-3.5 rounded-full transition disabled:opacity-50 ${
            micEnabled ? 'bg-slate-800 hover:bg-slate-700' : 'bg-rose-600 hover:bg-rose-700'
          }`}
        >
          {micEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        </button>

        <button
          type="button"
          onClick={toggleCam}
          disabled={!canCapture || connState !== "connected"}
          aria-pressed={camEnabled}
          title={camEnabled ? t("Tắt camera") : t("Bật camera")}
          className={`p-3.5 rounded-full transition disabled:opacity-50 ${
            camEnabled ? 'bg-slate-800 hover:bg-slate-700' : 'bg-rose-600 hover:bg-rose-700'
          }`}
        >
          {camEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
        </button>

        {typeof navigator.mediaDevices?.getDisplayMedia === "function" && (
          <button type="button" onClick={toggleScreenShare} disabled={shareBusy || connState !== "connected"}
            aria-pressed={sharing} aria-label={sharing ? t("Dừng chia sẻ màn hình") : t("Chia sẻ màn hình")}
            title={sharing ? t("Dừng chia sẻ màn hình") : t("Chia sẻ màn hình")}
            className={"rounded-full p-3.5 disabled:opacity-50 " + (sharing ? "bg-hen-600" : "bg-slate-800")}>
            <MonitorUp className="h-5 w-5" />
          </button>
        )}
        <button
          type="button"
          onClick={onLeave}
          title={t("Rời cuộc gọi")}
          className="px-5 py-3.5 rounded-full bg-rose-600 hover:bg-rose-700 flex items-center gap-2 text-sm font-semibold transition"
        >
          <PhoneOff className="w-5 h-5" />
          {t("Rời cuộc gọi")}
        </button>
      </footer>
    </div>
  );
}

function mapMediaDeviceError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Trình duyệt chưa được cấp quyền Micro/Camera. Vui lòng bật quyền thiết bị rồi thử lại.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Không tìm thấy Micro hoặc Camera trên thiết bị này.';
  }
  return err instanceof Error ? err.message : 'Không thể truy cập Micro hoặc Camera.';
}
