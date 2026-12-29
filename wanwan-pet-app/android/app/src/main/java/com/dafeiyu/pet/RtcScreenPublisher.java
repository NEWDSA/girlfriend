package com.dafeiyu.pet;

import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjection;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.WindowManager;

import org.json.JSONObject;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpParameters;
import org.webrtc.RtpSender;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoCapturer;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * 手机屏幕的 WebRTC 发布端：观看端 Offer（recvonly）→ 本端 Answer（sendonly）。
 * 所有公开方法都投影到单线程 executor，避免原生 PeerConnection 状态并发。
 */
public final class RtcScreenPublisher {
    private static final String TAG = "WanwanRtc";
    private static final String DIRECTION = "phone-screen";

    public interface Listener {
        void onSignal(JSONObject signal);
        void onState(String state, String message);
    }

    private final Context context;
    private final Listener listener;
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());

    private EglBase egl;
    private PeerConnectionFactory factory;
    private PeerConnection peer;
    private VideoCapturer capturer;
    private SurfaceTextureHelper surfaceHelper;
    private VideoSource source;
    private VideoTrack track;
    private RtpSender sender;

    private String sessionId = "";
    private boolean released;
    private boolean answerSent;
    private boolean connectedOnce;
    private final List<IceCandidate> pendingIce = new ArrayList<>();
    private volatile int width = 1280;
    private volatile int height = 720;
    private int fps = 30;
    private int maxBitrate = 6_000_000;

    public RtcScreenPublisher(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    public String sessionId() {
        return sessionId;
    }

    public boolean matches(String id) {
        return sessionId.isEmpty() || sessionId.equals(id);
    }

    public int videoWidth() { return width; }
    public int videoHeight() { return height; }

    /** 录屏授权完成、服务已进入前台后调用；重复调用不重建 factory。 */
    public synchronized void prepare(Intent projectionData, int maxWidth, int targetFps) {
        run(() -> prepareInternal(projectionData, maxWidth, targetFps));
    }

    private void prepareInternal(Intent data, int maxWidth, int targetFps) {
        if (released || factory != null) return;
        try {
            Log.i(TAG, "prepare: " + maxWidth + "x?" + " fps=" + targetFps);
            DisplayMetrics dm = new DisplayMetrics();
            WindowManager wm = (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) wm.getDefaultDisplay().getRealMetrics(dm);
            int srcW = Math.max(320, dm.widthPixels);
            int srcH = Math.max(320, dm.heightPixels);
            float scale = Math.min(1f, Math.max(360, maxWidth) / (float) srcW);
            width = even(Math.round(srcW * scale));
            height = even(Math.round(srcH * scale));
            fps = Math.max(10, Math.min(30, targetFps));
            maxBitrate = width >= 1600 ? 8_000_000 : width >= 1000 ? 6_000_000 : 3_500_000;

            egl = EglBase.create();
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions
                    .builder(context)
                    .setEnableInternalTracer(false)
                    .createInitializationOptions());
            factory = PeerConnectionFactory.builder()
                    .setVideoEncoderFactory(new DefaultVideoEncoderFactory(
                            egl.getEglBaseContext(), true, true))
                    .setVideoDecoderFactory(new org.webrtc.DefaultVideoDecoderFactory(
                            egl.getEglBaseContext()))
                    .createPeerConnectionFactory();
            surfaceHelper = SurfaceTextureHelper.create("wanwan-screen-capture", egl.getEglBaseContext());
            capturer = new ScreenCapturerAndroid(data, new MediaProjection.Callback() {
                @Override public void onStop() {
                    run(() -> listener.onState("stopped", "屏幕录制已结束"));
                }
            });
            source = factory.createVideoSource(true);
            capturer.initialize(surfaceHelper, context, source.getCapturerObserver());
            capturer.startCapture(width, height, fps);
            track = factory.createVideoTrack("wanwan-screen", source);
            track.setEnabled(true);
            Log.i(TAG, "capture started " + width + "x" + height + " @ " + fps);
            listener.onState("ready", "");
        } catch (Throwable t) {
            Log.w(TAG, "prepare failed", t);
            listener.onState("error", "RTC 采集启动失败");
            release();
        }
    }

    public void onSignal(JSONObject msg) {
        final String id = msg.optString("sessionId", "");
        final JSONObject signal = msg.optJSONObject("signal");
        if (signal == null || id.isEmpty()) return;
        run(() -> handleSignal(id, signal));
    }

    private void handleSignal(String id, JSONObject signal) {
        if (released) return;
        String type = signal.optString("type", "");
        if ("bye".equals(type)) {
            listener.onState("stopped", "电脑结束了实时画面");
            release();
            return;
        }
        if ("error".equals(type)) {
            listener.onState("error", signal.optString("message", "RTC 信令错误"));
            return;
        }
        if (factory == null || capturer == null) return; // 授权尚未完成，服务端会在 ready 后重发 Offer。
        if (!sessionId.isEmpty() && !sessionId.equals(id)) {
            if (!"offer".equals(type)) return;
            // 只重建 PeerConnection，继续复用已经授权的采集和视频轨。
            closePeer();
            sessionId = "";
        }
        try {
            if ("offer".equals(type) && peer == null) {
                Log.i(TAG, "offer " + id);
                sessionId = id;
                PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(
                        Collections.emptyList());
                config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
                config.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
                config.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
                config.rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE;
                config.candidateNetworkPolicy = PeerConnection.CandidateNetworkPolicy.ALL;
                config.networkPreference = PeerConnection.AdapterType.WIFI;
                config.disableIPv6OnWifi = true;
                config.enableIceGatheringOnAnyAddressPorts = true;
                peer = factory.createPeerConnection(config, new PeerObserver());
                if (peer == null) throw new IllegalStateException("createPeerConnection=null");
                sender = peer.addTrack(track, Collections.singletonList("wanwan-screen"));
                applySenderParameters();
                String sdp = signal.optString("sdp", "");
                pendingIce.clear();
                peer.setRemoteDescription(new SimpleSdpObserver("remote-offer") {
                    @Override public void onSetSuccess() {
                        run(() -> {
                            if (peer == null || released) return;
                            for (IceCandidate candidate : pendingIce) peer.addIceCandidate(candidate);
                            pendingIce.clear();
                            createAnswer();
                        });
                    }
                }, new SessionDescription(SessionDescription.Type.OFFER, sdp));
            } else if ("ice".equals(type) && peer != null) {
                String candidate = signal.optString("candidate", "");
                String mid = signal.optString("sdpMid", "");
                int index = signal.optInt("sdpMLineIndex", 0);
                if (!candidate.isEmpty()) {
                    IceCandidate ice = new IceCandidate(mid, index, candidate);
                    if (peer.getRemoteDescription() != null) peer.addIceCandidate(ice);
                    else if (pendingIce.size() < 80) pendingIce.add(ice);
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "handle signal failed: " + type, t);
            listener.onState("error", "RTC 建连失败");
        }
    }

    private void createAnswer() {
        if (peer == null || released) return;
        MediaConstraints constraints = new MediaConstraints();
        peer.createAnswer(new SimpleSdpObserver("create-answer") {
            @Override public void onCreateSuccess(SessionDescription description) {
                run(() -> {
                    if (peer == null || released) return;
                    peer.setLocalDescription(new SimpleSdpObserver("local-answer") {
                        @Override public void onSetSuccess() {
                            JSONObject answer = new JSONObject();
                            try {
                                answer.put("type", "answer");
                                answer.put("sdp", peer.getLocalDescription().description);
                                sendSignal(answer);
                                answerSent = true;
                                listener.onState("answering", "正在建立 RTC 连接");
                            } catch (Exception ignored) {}
                        }
                    }, description);
                });
            }
        }, constraints);
    }

    private void applySenderParameters() {
        if (sender == null) return;
        try {
            RtpParameters params = sender.getParameters();
            params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE;
            if (params.encodings != null && !params.encodings.isEmpty()) {
                for (RtpParameters.Encoding encoding : params.encodings) {
                    encoding.active = true;
                    encoding.maxBitrateBps = maxBitrate;
                    encoding.minBitrateBps = 300_000;
                    encoding.maxFramerate = fps;
                    encoding.bitratePriority = 1.5;
                    encoding.networkPriority = 3;
                }
                sender.setParameters(params);
            }
        } catch (Throwable t) {
            Log.w(TAG, "sender params", t);
        }
    }

    private void closePeer() {
        try { if (peer != null) peer.close(); } catch (Throwable ignored) {}
        try { if (sender != null) sender.setTrack(null, false); } catch (Throwable ignored) {}
        try { if (peer != null) peer.dispose(); } catch (Throwable ignored) {}
        peer = null;
        sender = null;
        answerSent = false;
    }

    private void sendSignal(JSONObject signal) {
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "rtc-signal");
            msg.put("sessionId", sessionId);
            msg.put("direction", DIRECTION);
            msg.put("signal", signal);
            listener.onSignal(msg);
        } catch (Exception ignored) {}
    }

    private void run(Runnable action) {
        runInternal(action, false);
    }

    private void runInternal(Runnable action, boolean afterRelease) {
        handler.post(() -> {
            if (released && !afterRelease) return;
            try { action.run(); } catch (Throwable t) { Log.w(TAG, "rtc run", t); }
        });
    }

    /** 释放幂等；最后一个清理任务允许在 released=true 后执行。 */
    public void release() {
        runInternal(this::releaseInternal, true);
    }

    private void releaseInternal() {
        released = true;
        Log.i(TAG, "release begin");
        // 先停止生产帧，再断开 PeerConnection；否则编码/采集线程可能仍持有 source 或 EGL 纹理。
        try { if (capturer != null) { capturer.stopCapture(); } } catch (Throwable ignored) {}
        try { if (surfaceHelper != null) surfaceHelper.stopListening(); } catch (Throwable ignored) {}
        try { if (peer != null) peer.close(); } catch (Throwable ignored) {}
        try { if (sender != null) sender.setTrack(null, false); } catch (Throwable ignored) {}
        try { if (peer != null) peer.dispose(); } catch (Throwable ignored) {}
        peer = null;
        sender = null;
        try { if (track != null) track.dispose(); } catch (Throwable ignored) {}
        track = null;
        try { if (source != null) source.dispose(); } catch (Throwable ignored) {}
        source = null;
        try { if (capturer != null) capturer.dispose(); } catch (Throwable ignored) {}
        capturer = null;
        try { if (surfaceHelper != null) surfaceHelper.dispose(); } catch (Throwable ignored) {}
        surfaceHelper = null;
        try { if (factory != null) factory.dispose(); } catch (Throwable ignored) {}
        factory = null;
        try { if (egl != null) egl.release(); } catch (Throwable ignored) {}
        egl = null;
        Log.i(TAG, "release end");
    }

    private static int even(int value) {
        return Math.max(320, value - (value & 1));
    }

    private final class PeerObserver implements PeerConnection.Observer {
        @Override public void onSignalingChange(PeerConnection.SignalingState state) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
            if (state == PeerConnection.IceConnectionState.FAILED) {
                listener.onState(connectedOnce ? "network-lost" : "error", "RTC 网络连接失败");
            } else if (state == PeerConnection.IceConnectionState.DISCONNECTED) {
                listener.onState("waiting", "RTC 连接中断，等待恢复");
            } else if (state == PeerConnection.IceConnectionState.CONNECTED
                    || state == PeerConnection.IceConnectionState.COMPLETED) {
                connectedOnce = true;
                listener.onState("streaming", "");
            }
        }
        @Override public void onIceConnectionReceivingChange(boolean receiving) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) {}
        @Override public void onIceCandidate(IceCandidate candidate) {
            Log.i(TAG, "local candidate: " + candidate.sdp);
            JSONObject ice = new JSONObject();
            try {
                ice.put("type", "ice");
                ice.put("candidate", candidate.sdp);
                ice.put("sdpMid", candidate.sdpMid == null ? "" : candidate.sdpMid);
                ice.put("sdpMLineIndex", candidate.sdpMLineIndex);
                sendSignal(ice);
            } catch (Exception ignored) {}
        }
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
        @Override public void onAddStream(org.webrtc.MediaStream stream) {}
        @Override public void onRemoveStream(org.webrtc.MediaStream stream) {}
        @Override public void onDataChannel(org.webrtc.DataChannel channel) {}
        @Override public void onRenegotiationNeeded() {}
    }

    private static abstract class SimpleSdpObserver implements org.webrtc.SdpObserver {
        private final String operation;
        SimpleSdpObserver(String operation) { this.operation = operation; }
        @Override public void onCreateSuccess(SessionDescription description) {}
        @Override public void onSetSuccess() {}
        @Override public void onCreateFailure(String error) { Log.w(TAG, operation + " create: " + error); }
        @Override public void onSetFailure(String error) { Log.w(TAG, operation + " set: " + error); }
    }
}
