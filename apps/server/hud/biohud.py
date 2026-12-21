#!/usr/bin/env python3
"""
BIO-SCAN HUD for the tab "Видео": finds people in one piece of a video and draws a biometric scan over them.

The panel's server (apps/server/src/videos/bioscan.ts) calls it for every piece that gets the HUD; the rest of the video
is copied as it is. Frames come from ffmpeg and go back to ffmpeg; nothing is changed outside the asked seconds.
Prints "P <stage> <share>" lines as it goes and one "DONE <json>" line at the end.

Detection, on a copy of the frame only: YuNet for faces and their five points, YOLOv8n-pose for people far away, at night,
in profile or from the back (with two half-frame passes on wide frames), dark frames brightened for the detectors.
Everything written on the picture is plain ASCII and says only what was measured: no names, ages or accounts are given
to the people in the video.
"""
import argparse
import json
import math
import os
import subprocess
import sys
import wave
from fractions import Fraction

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

# ---------- settings ----------

YUNET_SCORE = 0.55
YUNET_NMS = 0.30
YUNET_MAX_SIDE = 1280
POSE_CONF = 0.28
POSE_IOU = 0.45
KPT_CONF = 0.25
DARK_LUMA = 95
DETECT_HZ = 5
CUT_DIFF = 16.0
RELINK_S = 0.5     # a target that ends at a cut passes its lock to the one that starts right after
TRACK_GAP_S = 0.8
SCAN_S = 0.8        # cyan scanning before the lock
CARD_AT_S = 0.95    # the card comes in after the lock
SFX_GAIN = 0.15
SR = 48000

CYAN = (255, 214, 64)      # BGR
EMERALD = (140, 232, 40)
GREEN = (110, 255, 70)
WHITE = (255, 255, 255)
INK = (26, 18, 12)
DARK = (30, 20, 12)

HEAD_KPTS = (0, 1, 2, 3, 4)
BODY_KPTS = (5, 6, 11, 12, 13, 14, 15, 16)


def say(*parts):
    print(*parts, flush=True)


def smoothstep(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def lerp_color(a, b, k):
    return tuple(int(round(a[i] + (b[i] - a[i]) * k)) for i in range(3))


def iou(a, b):
    ax0, ay0, aw, ah = a
    bx0, by0, bw, bh = b
    x0, y0 = max(ax0, bx0), max(ay0, by0)
    x1, y1 = min(ax0 + aw, bx0 + bw), min(ay0 + ah, by0 + bh)
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


# ---------- detection ----------

class Detector:
    def __init__(self, models, width, height):
        self.face = cv2.FaceDetectorYN.create(f"{models}/face_detection_yunet_2023mar.onnx", "", (320, 320), YUNET_SCORE, YUNET_NMS, 5000)
        self.pose = cv2.dnn.readNetFromONNX(f"{models}/yolov8n-pose.onnx")
        self.clahe = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(8, 8))
        self.gamma = np.array([((i / 255.0) ** 0.62) * 255 for i in range(256)], np.uint8)
        self.wide = width / height >= 1.6
        self.width, self.height = width, height

    def brighten(self, img):
        """A dark frame made easier for the detectors; the video itself is not touched."""
        small = cv2.resize(img, (160, 90), interpolation=cv2.INTER_AREA)
        if cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).mean() >= DARK_LUMA:
            return img
        lab = cv2.cvtColor(cv2.LUT(img, self.gamma), cv2.COLOR_BGR2LAB)
        l, a, b = cv2.split(lab)
        return cv2.cvtColor(cv2.merge((self.clahe.apply(l), a, b)), cv2.COLOR_LAB2BGR)

    def faces(self, img):
        h, w = img.shape[:2]
        s = min(1.0, YUNET_MAX_SIDE / max(w, h))
        work = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA) if s < 1 else img
        self.face.setInputSize((work.shape[1], work.shape[0]))
        _, found = self.face.detect(work)
        out = []
        for f in found if found is not None else []:
            x, y, fw, fh = (float(v) / s for v in f[:4])
            lm = [(float(f[4 + 2 * k]) / s, float(f[5 + 2 * k]) / s) for k in range(5)]
            eyes = math.hypot(lm[0][0] - lm[1][0], lm[0][1] - lm[1][1])
            out.append({"box": (x, y, fw, fh), "score": float(f[14]), "kind": "face", "lm": lm, "orient": "FRONT" if eyes / max(fw, 1) >= 0.22 else "PROFILE"})
        return out

    def _pose_pass(self, img, x0):
        h, w = img.shape[:2]
        r = min(640 / w, 640 / h)
        nw, nh = round(w * r), round(h * r)
        canvas = np.full((640, 640, 3), 114, np.uint8)
        px, py = (640 - nw) // 2, (640 - nh) // 2
        canvas[py:py + nh, px:px + nw] = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA if r < 1 else cv2.INTER_LINEAR)
        self.pose.setInput(cv2.dnn.blobFromImage(canvas, 1 / 255.0, (640, 640), swapRB=True))
        rows = self.pose.forward()[0].T
        rows = rows[rows[:, 4] >= POSE_CONF]
        out = []
        for row in rows:
            cx, cy, bw, bh = (float(v) for v in row[:4])
            k = row[5:].reshape(17, 3).astype(np.float64)
            kpts = np.stack([(k[:, 0] - px) / r + x0, (k[:, 1] - py) / r, k[:, 2]], 1)
            out.append({"box": ((cx - bw / 2 - px) / r + x0, (cy - bh / 2 - py) / r, bw / r, bh / r), "score": float(row[4]), "kpts": kpts})
        return out

    def people(self, img):
        found = self._pose_pass(img, 0)
        if self.wide:
            # Two overlapping halves: small figures far away come out twice as large.
            w = img.shape[1]
            a, b = int(w * 0.58), int(w * 0.42)
            found += self._pose_pass(img[:, :a], 0) + self._pose_pass(img[:, b:], b)
        if not found:
            return []
        keep = cv2.dnn.NMSBoxes([list(p["box"]) for p in found], [p["score"] for p in found], POSE_CONF, POSE_IOU)
        return [found[i] for i in np.array(keep).flatten()]

    @staticmethod
    def is_person(p):
        """Signs, posts and headlights out: enough points of a body, standing the right way up."""
        k = p["kpts"]
        ok = k[:, 2] >= KPT_CONF
        if ok.sum() < 5 or sum(ok[i] for i in BODY_KPTS) < 2:
            return False
        ys = lambda idx: [k[i, 1] for i in idx if ok[i]]
        sh, hip, knee = ys((5, 6)), ys((11, 12)), ys((13, 14))
        if sh and hip and not np.mean(sh) < np.mean(hip):
            return False
        if hip and knee and not np.mean(hip) < np.mean(knee):
            return False
        return True

    @staticmethod
    def head_of(p):
        """The head of a person from the pose: from its points, over the shoulders from the back, or the top of the body."""
        k = p["kpts"]
        ok = k[:, 2] >= KPT_CONF
        bx, by, bw, bh = p["box"]
        head = [(k[i, 0], k[i, 1]) for i in HEAD_KPTS if ok[i]]
        shoulders = [(k[i, 0], k[i, 1]) for i in (5, 6) if ok[i]]
        sw = abs(shoulders[0][0] - shoulders[1][0]) if len(shoulders) == 2 else bw * 0.4
        if head:
            cx = float(np.mean([q[0] for q in head]))
            cy = float(np.mean([q[1] for q in head]))
            spread = max((math.hypot(a[0] - b[0], a[1] - b[1]) for a in head for b in head), default=0.0)
            size = max(0.7 * sw, 1.8 * spread, 0.09 * bh, 6.0)
            box = (cx - size / 2, cy - size * 0.55, size, size * 1.2)
        elif len(shoulders) == 2:
            cx = (shoulders[0][0] + shoulders[1][0]) / 2
            cy = (shoulders[0][1] + shoulders[1][1]) / 2 - 0.55 * sw
            size = max(0.7 * sw, 6.0)
            box = (cx - size / 2, cy - size * 0.6, size, size * 1.2)
        else:
            hh = 0.17 * bh
            hw = min(bw, hh * 0.85)
            box = (bx + bw / 2 - hw / 2, by, hw, hh)
        front = ok[0] and ok[1] and ok[2]
        some = ok[0] or ok[1] or ok[2]
        lm = [(k[i, 0], k[i, 1]) for i in (2, 1, 0) if ok[i]]
        return {"box": box, "score": p["score"], "kind": "pose", "lm": lm or None, "orient": "FRONT" if front else "PROFILE" if some else "BACK", "body": p["box"]}

    def detect(self, frame):
        img = self.brighten(frame)
        faces = self.faces(img)
        heads = list(faces)
        for p in self.people(img):
            if not self.is_person(p):
                continue
            h = self.head_of(p)
            hx, hy, hw, hh = h["box"]
            hc = (hx + hw / 2, hy + hh / 2)
            dup = False
            for f in faces:
                fx, fy, fw, fh = f["box"]
                fc = (fx + fw / 2, fy + fh / 2)
                inside = abs(hc[0] - fc[0]) < fw * 0.9 and abs(hc[1] - fc[1]) < fh * 0.9
                bx, by, bw, bh = p["box"]
                in_body = bx <= fc[0] <= bx + bw and by <= fc[1] <= by + bh * 0.35
                if iou(h["box"], f["box"]) > 0.15 or inside or in_body:
                    f.setdefault("body", p["box"])
                    dup = True
                    break
            if not dup:
                heads.append(h)
        return heads


# ---------- tracking ----------

class Track:
    def __init__(self, tid, epoch):
        self.id = tid
        self.epoch = epoch
        self.pts = []  # (t, head)

    def last(self):
        return self.pts[-1]


def link(steps, cuts):
    """Heads of every step joined into the people they belong to; a cut of the scene starts everyone anew."""
    tracks, epoch, cut_i, next_id = [], 0, 0, 1
    cuts = sorted(cuts)
    for t, heads in steps:
        while cut_i < len(cuts) and cuts[cut_i] <= t + 1e-6:
            epoch += 1
            cut_i += 1
        alive = [tr for tr in tracks if tr.epoch == epoch and t - tr.last()[0] <= TRACK_GAP_S]
        pairs = []
        for hi, h in enumerate(heads):
            hx, hy, hw, hh = h["box"]
            for tr in alive:
                lx, ly, lw, lh = tr.last()[1]["box"]
                d = math.hypot(hx + hw / 2 - lx - lw / 2, hy + hh / 2 - ly - lh / 2) / max(hw, hh, lw, lh)
                ratio = (hw * hh) / max(1e-6, lw * lh)
                if d < 0.9 and 0.4 < ratio < 2.5:
                    pairs.append((d, hi, tr))
        pairs.sort(key=lambda x: x[0])
        used_h, used_t = set(), set()
        for d, hi, tr in pairs:
            if hi in used_h or tr.id in used_t:
                continue
            tr.pts.append((t, heads[hi]))
            used_h.add(hi)
            used_t.add(tr.id)
        for hi, h in enumerate(heads):
            if hi not in used_h:
                tr = Track(next_id, epoch)
                next_id += 1
                tr.pts.append((t, h))
                tracks.append(tr)
    # Seen at three steps at least (about half a second): a hand or a sign caught once is not a target.
    tracks = [tr for tr in tracks if len(tr.pts) >= 3]
    for tr in tracks:
        smooth(tr)
        tr.score = float(np.mean([h["score"] for _, h in tr.pts]))
        tr.root = tr.id
    # Across a cut of the scene the camera often shows the same people again: the lock goes on instead of starting anew.
    taken = set()
    for tr in sorted(tracks, key=lambda x: x.pts[0][0]):
        start = tr.pts[0][0]
        before = [e for e in tracks if e is not tr and e.id not in taken and 0 <= start - e.pts[-1][0] <= RELINK_S]
        if not before:
            continue
        sx, sy, sw, sh = tr.pts[0][1]["box"]
        near = min(before, key=lambda e: math.hypot(e.pts[-1][1]["box"][0] + e.pts[-1][1]["box"][2] / 2 - sx - sw / 2, e.pts[-1][1]["box"][1] + e.pts[-1][1]["box"][3] / 2 - sy - sh / 2))
        taken.add(near.id)
        tr.root = near.root
    return tracks


def smooth(tr, alpha=0.6):
    """Forward and back, so the box neither trembles nor lags behind."""
    vals = np.array([[h["box"][0] + h["box"][2] / 2, h["box"][1] + h["box"][3] / 2, h["box"][2], h["box"][3]] for _, h in tr.pts], np.float64)
    fwd = vals.copy()
    for i in range(1, len(vals)):
        fwd[i] = alpha * vals[i] + (1 - alpha) * fwd[i - 1]
    back = fwd.copy()
    for i in range(len(vals) - 2, -1, -1):
        back[i] = alpha * fwd[i] + (1 - alpha) * back[i + 1]
    for (t, h), (cx, cy, w, hh) in zip(tr.pts, back):
        h["box"] = (cx - w / 2, cy - hh / 2, w, hh)


def track_at(tr, t, half_step):
    pts = tr.pts
    if t < pts[0][0] - half_step or t > pts[-1][0] + half_step:
        return None
    j = next((i for i, (pt, _) in enumerate(pts) if pt > t), len(pts))
    a = pts[max(0, j - 1)]
    b = pts[min(len(pts) - 1, j)]
    if b[0] - a[0] > TRACK_GAP_S and t - a[0] > half_step and b[0] - t > half_step:
        return None
    k = 0.0 if b[0] == a[0] else min(1.0, max(0.0, (t - a[0]) / (b[0] - a[0])))
    box = tuple(a[1]["box"][i] + (b[1]["box"][i] - a[1]["box"][i]) * k for i in range(4))
    near = a[1] if k < 0.5 else b[1]
    lm = None
    la, lb = a[1].get("lm"), b[1].get("lm")
    if la and lb and len(la) == len(lb):
        lm = [(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k) for p, q in zip(la, lb)]
    elif near.get("lm"):
        lm = near["lm"]
    return {"box": box, "lm": lm, "kind": near["kind"], "orient": near["orient"], "score": near["score"]}


# ---------- drawing helpers ----------

class Paint:
    def __init__(self, width, height, mono, bold):
        self.W, self.H = width, height
        self.u = max(width, height) / 1920
        self.fonts = {"mono": mono, "bold": bold}
        self.font_cache, self.text_cache, self.mask_cache, self.ring_cache = {}, {}, {}, {}

    def px(self, v):
        return max(1, int(round(v * self.u)))

    def font(self, key, size):
        k = (key, size)
        if k not in self.font_cache:
            try:
                self.font_cache[k] = ImageFont.truetype(self.fonts[key], size)
            except OSError:
                self.font_cache[k] = ImageFont.load_default(size)
        return self.font_cache[k]

    def text_img(self, text, key, size, color):
        k = (text, key, size, color)
        img = self.text_cache.get(k)
        if img is None:
            if len(self.text_cache) > 4000:
                self.text_cache.clear()
            f = self.font(key, size)
            x0, y0, x1, y1 = f.getbbox(text)
            im = Image.new("RGBA", (max(1, x1 - min(0, x0) + 2), max(1, y1 + 2)), (0, 0, 0, 0))
            ImageDraw.Draw(im).text((-min(0, x0) + 1, 0), text, font=f, fill=(*color, 255))
            img = np.asarray(im, np.float32)
            self.text_cache[k] = img
        return img

    def blit(self, frame, img, x, y, alpha=1.0):
        h, w = img.shape[:2]
        x, y = int(round(x)), int(round(y))
        X0, Y0, X1, Y1 = max(0, x), max(0, y), min(self.W, x + w), min(self.H, y + h)
        if X1 <= X0 or Y1 <= Y0 or alpha <= 0:
            return
        part = img[Y0 - y:Y1 - y, X0 - x:X1 - x]
        a = part[:, :, 3:4] / 255.0 * alpha
        roi = frame[Y0:Y1, X0:X1].astype(np.float32)
        frame[Y0:Y1, X0:X1] = (roi * (1 - a) + part[:, :, :3] * a).astype(np.uint8)

    def text(self, frame, x, y, text, key, size, color, alpha=1.0):
        img = self.text_img(text, key, size, color)
        self.blit(frame, img, x, y, alpha)
        return img.shape[1], img.shape[0]

    def text_size(self, text, key, size):
        img = self.text_img(text, key, size, WHITE)
        return img.shape[1], img.shape[0]

    def mask(self, w, h, r):
        k = (w, h, r)
        if k not in self.mask_cache:
            im = Image.new("L", (w, h), 0)
            ImageDraw.Draw(im).rounded_rectangle([0, 0, w - 1, h - 1], r, fill=255)
            self.mask_cache[k] = np.asarray(im, np.float32)[:, :, None] / 255.0
        return self.mask_cache[k]

    def clip(self, x, y, w, h):
        x, y, w, h = int(round(x)), int(round(y)), max(1, int(round(w))), max(1, int(round(h)))
        return x, y, w, h, max(0, x), max(0, y), min(self.W, x + w), min(self.H, y + h)

    def fill(self, frame, x, y, w, h, color, alpha, r=0):
        x, y, w, h, X0, Y0, X1, Y1 = self.clip(x, y, w, h)
        if X1 <= X0 or Y1 <= Y0 or alpha <= 0:
            return
        m = (self.mask(w, h, r)[Y0 - y:Y1 - y, X0 - x:X1 - x] if r else 1.0) * alpha
        roi = frame[Y0:Y1, X0:X1].astype(np.float32)
        frame[Y0:Y1, X0:X1] = (roi * (1 - m) + np.array(color, np.float32) * m).astype(np.uint8)

    def glass(self, frame, x, y, w, h, r, alpha, tint=DARK):
        """Frosted glass: what lies behind the card, blurred and darkened."""
        x, y, w, h, X0, Y0, X1, Y1 = self.clip(x, y, w, h)
        if X1 <= X0 or Y1 <= Y0 or alpha <= 0:
            return
        roi = frame[Y0:Y1, X0:X1]
        blur = cv2.GaussianBlur(roi, (0, 0), 10 * self.u).astype(np.float32)
        frosted = blur * 0.5 + np.array(tint, np.float32) * 0.5
        m = self.mask(w, h, r)[Y0 - y:Y1 - y, X0 - x:X1 - x] * alpha
        frame[Y0:Y1, X0:X1] = (roi.astype(np.float32) * (1 - m) + frosted * m).astype(np.uint8)

    def ring(self, frame, x, y, w, h, r, color, thick, alpha):
        """A rounded outline."""
        x, y, w, h = int(round(x)), int(round(y)), max(2, int(round(w))), max(2, int(round(h)))
        k = (w, h, r, color, thick)
        img = self.ring_cache.get(k)
        if img is None:
            if len(self.ring_cache) > 400:
                self.ring_cache.clear()
            im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            ImageDraw.Draw(im).rounded_rectangle([0, 0, w - 1, h - 1], r, outline=(*color, 255), width=thick)
            img = np.asarray(im, np.float32)
            self.ring_cache[k] = img
        self.blit(frame, img, x, y, alpha)

    def line(self, frame, a, b, color, thick, alpha=1.0):
        if alpha >= 0.99:
            cv2.line(frame, (int(a[0]), int(a[1])), (int(b[0]), int(b[1])), color, thick, cv2.LINE_AA)
            return
        x0, y0 = int(min(a[0], b[0])) - thick - 1, int(min(a[1], b[1])) - thick - 1
        x1, y1 = int(max(a[0], b[0])) + thick + 2, int(max(a[1], b[1])) + thick + 2
        X0, Y0, X1, Y1 = max(0, x0), max(0, y0), min(self.W, x1), min(self.H, y1)
        if X1 <= X0 or Y1 <= Y0:
            return
        layer = frame[Y0:Y1, X0:X1].copy()
        cv2.line(layer, (int(a[0]) - X0, int(a[1]) - Y0), (int(b[0]) - X0, int(b[1]) - Y0), color, thick, cv2.LINE_AA)
        frame[Y0:Y1, X0:X1] = cv2.addWeighted(layer, alpha, frame[Y0:Y1, X0:X1], 1 - alpha, 0)


def overlap(a, b):
    return max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])) * max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))


# ---------- the HUD ----------

class Hud:
    def __init__(self, args, tracks, steps_shown, step_s):
        self.W, self.H = args.width, args.height
        self.p = Paint(self.W, self.H, args.font_mono, args.font_bold)
        self.tracks = {tr.id: tr for tr in tracks}
        self.root = {tr.id: tr.root for tr in tracks}
        roots = sorted({tr.root for tr in tracks}, key=lambda r: min(tr.pts[0][0] for tr in tracks if tr.root == r))
        self.order = {r: i + 1 for i, r in enumerate(roots)}
        # Game mode: each target gets a made-up profile; two on screen at once never share one.
        self.people = json.loads(args.people)
        self.who = {}
        if self.people:
            span = {r: (min(tr.pts[0][0] for tr in tracks if tr.root == r), max(tr.pts[-1][0] for tr in tracks if tr.root == r)) for r in roots}
            for i, r in enumerate(roots):
                busy = {self.who[o] for o in self.who if span[o][0] <= span[r][1] and span[r][0] <= span[o][1]}
                self.who[r] = next((k for k in range(len(self.people)) if k not in busy), i % len(self.people))
        self.steps_shown = steps_shown  # [(t, [ids])]
        self.half = step_s * 0.6
        # When each target was first framed; a target that goes on after a cut keeps the time of the first.
        self.since = {}
        for t, ids in steps_shown:
            for i in ids:
                self.since.setdefault(self.root[i], t)
        self.zoom_on = args.zoom
        self.z, self.c = 1.0, (self.W / 2, self.H / 2)
        self.place = {}

    def shown(self, t):
        ids = []
        for st, s_ids in self.steps_shown:
            if st > t + 1e-6:
                break
            ids = s_ids
        out = []
        for i in ids:
            at = track_at(self.tracks[i], t, self.half)
            if at is not None:
                out.append((i, at))
        return out

    def view(self, frame, targets, t, rng, dt):
        """A slow push toward the group, wide enough that no face is cut by the edge."""
        if not self.zoom_on:
            return frame, (0.0, 0.0, 1.0)
        W, H = self.W, self.H
        s, e = rng
        env = smoothstep((t - s) / 0.8) * smoothstep((e - t) / 0.6)
        goal_z, goal_c = 1.0, (W / 2, H / 2)
        if targets:
            xs0 = min(a["box"][0] for _, a in targets)
            ys0 = min(a["box"][1] for _, a in targets)
            xs1 = max(a["box"][0] + a["box"][2] for _, a in targets)
            ys1 = max(a["box"][1] + a["box"][3] for _, a in targets)
            m = 0.10 * min(W, H)
            fit = min(W / (xs1 - xs0 + 2 * m), H / (ys1 - ys0 + 2 * m))
            share = (xs1 - xs0) * (ys1 - ys0) / (W * H)
            goal_z = max(1.0, min(fit, 1.12 + 0.14 * (1 - min(1.0, share / 0.2))))
            goal_c = ((xs0 + xs1) / 2, (ys0 + ys1) / 2)
        k = 1 - math.exp(-dt / 0.5)
        self.z += (goal_z - self.z) * k
        self.c = (self.c[0] + (goal_c[0] - self.c[0]) * k, self.c[1] + (goal_c[1] - self.c[1]) * k)
        z = 1 + (self.z - 1) * env
        if z <= 1.001:
            return frame, (0.0, 0.0, 1.0)
        vw, vh = W / z, H / z
        cx = min(max(self.c[0], vw / 2), W - vw / 2)
        cy = min(max(self.c[1], vh / 2), H - vh / 2)
        # Every target inside the view, with a little room: moved if it can be, wider if it cannot.
        pad = 0.03 * min(W, H)
        for _, a in targets:
            x, y, w, h = a["box"]
            for lo, hi, size, axis in ((x - pad, x + w + pad, vw, 0), (y - pad, y + h + pad, vh, 1)):
                c = cx if axis == 0 else cy
                if hi - lo > size:
                    z = max(1.0, min(z, (W if axis == 0 else H) / (hi - lo)))
                    vw, vh = W / z, H / z
                if lo < c - size / 2:
                    c = lo + size / 2
                if hi > c + size / 2:
                    c = hi - size / 2
                if axis == 0:
                    cx = min(max(c, vw / 2), W - vw / 2)
                else:
                    cy = min(max(c, vh / 2), H - vh / 2)
        vx, vy = cx - vw / 2, cy - vh / 2
        m = np.float32([[z, 0, -vx * z], [0, z, -vy * z]])
        return cv2.warpAffine(frame, m, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), (vx, vy, z)

    def draw(self, frame, t, rng, dt):
        src = frame
        targets = self.shown(t)
        frame, (vx, vy, z) = self.view(frame, targets, t, rng, dt)
        frame = frame.copy() if frame is src else np.ascontiguousarray(frame)
        p, u = self.p, self.p.u
        to = lambda q: ((q[0] - vx) * z, (q[1] - vy) * z)
        boxes, plaques, items = [], [], []
        for tid, a in targets:
            x, y, w, h = a["box"]
            (x0, y0), (x1, y1) = to((x, y)), to((x + w, y + h))
            side = max(x1 - x0, y1 - y0)
            least = 40 * u
            if x1 - x0 < least:
                cx = (x0 + x1) / 2
                x0, x1 = cx - least / 2, cx + least / 2
            if y1 - y0 < least * 1.15:
                cy = (y0 + y1) / 2
                y0, y1 = cy - least * 0.575, cy + least * 0.575
            box = (x0, y0, x1 - x0, y1 - y0)
            since = t - self.since.get(self.root[tid], t)
            boxes.append(box)
            items.append((tid, a, box, since, side))
            plaques.append((box[0], box[1] - 36 * u, max(box[2], 150 * u), 30 * u))
        bar = (20 * u, 18 * u, 620 * u, 44 * u)
        for tid, a, box, since, side in items:
            self.target(frame, tid, a, box, since, (vx, vy, z))
        placed = []
        for tid, a, box, since, side in items:
            if since >= CARD_AT_S:
                rect = self.card_place(tid, box, boxes, plaques, bar, placed)
                placed.append(rect)
                self.card(frame, src, tid, a, box, since, rect)
        self.top_bar(frame, t, rng, len(items), bar)
        return frame

    def target(self, frame, tid, a, box, since, v):
        p, u = self.p, self.p.u
        x, y, w, h = box
        lock = smoothstep((since - SCAN_S) / 0.35)
        col = lerp_color(CYAN, EMERALD, lock)
        thin = p.px(1.4)
        p.line(frame, (x, y), (x + w, y), col, thin, 0.55)
        p.line(frame, (x, y + h), (x + w, y + h), col, thin, 0.55)
        p.line(frame, (x, y), (x, y + h), col, thin, 0.55)
        p.line(frame, (x + w, y), (x + w, y + h), col, thin, 0.55)
        arm = max(12 * u, 0.26 * min(w, h))
        thick = p.px(3.2)
        for cx, cy, dx, dy in ((x, y, 1, 1), (x + w, y, -1, 1), (x, y + h, 1, -1), (x + w, y + h, -1, -1)):
            p.line(frame, (cx, cy), (cx + dx * arm, cy), col, thick)
            p.line(frame, (cx, cy), (cx, cy + dy * arm), col, thick)
        # The biometric points, coming one by one while it scans.
        vx, vy, z = v
        lm = a.get("lm")
        if lm:
            pts = [((q[0] - vx) * z, (q[1] - vy) * z) for q in lm]
            n = min(len(pts), int(since / 0.12) + 1)
            pts = pts[:n]
            if len(pts) == 5 and a["kind"] == "face":
                for i, j in ((0, 1), (0, 2), (1, 2), (2, 3), (2, 4), (3, 4)):
                    p.line(frame, pts[i], pts[j], col, p.px(1.2), 0.8)
            elif len(pts) >= 2:
                for i in range(len(pts) - 1):
                    p.line(frame, pts[i], pts[i + 1], col, p.px(1.2), 0.8)
            dot = max(2, p.px(3))
            for q in pts:
                if x - 2 <= q[0] <= x + w + 2 and y - 2 <= q[1] <= y + h + 2:
                    cv2.circle(frame, (int(q[0]), int(q[1])), dot, WHITE, -1, cv2.LINE_AA)
                    cv2.circle(frame, (int(q[0]), int(q[1])), dot + p.px(2), col, p.px(1), cv2.LINE_AA)
        else:
            c = (x + w / 2, y + h / 2)
            r = min(w, h) * 0.18
            p.line(frame, (c[0] - r, c[1]), (c[0] + r, c[1]), col, p.px(1.2), 0.8)
            p.line(frame, (c[0], c[1] - r), (c[0], c[1] + r), col, p.px(1.2), 0.8)
        who = self.person(tid)
        pct = f"{who['match']:.1f}%" if who else f"{a['score'] * 100:.1f}%"
        if since < SCAN_S:
            sy = y + h * ((since * 1.7) % 1.0)
            p.line(frame, (x + 2, sy), (x + w - 2, sy), CYAN, p.px(2), 0.9)
            p.fill(frame, x + 1, sy - 10 * u, w - 2, 10 * u, CYAN, 0.12)
            dots = "." * (1 + int(since * 6) % 3)
            p.text(frame, x, y - 30 * u, f"SCANNING{dots}", "mono", p.px(19), CYAN)
        else:
            flash = 1 - smoothstep((since - SCAN_S) / 0.22)
            if flash > 0:
                p.fill(frame, x, y, w, h, WHITE, 0.45 * flash)
            label = f"MATCH {pct}" if who else f"LOCK {pct}"
            tw, th = p.text_size(label, "mono", p.px(18))
            # Above the frame, inside the picture; under the top bar it goes inside the frame instead.
            lx = min(max(x, 4 * u), self.W - tw - 22 * u)
            ly = y - 36 * u if y - 36 * u > 70 * u or lx > 660 * u else y + 6 * u
            p.fill(frame, lx, ly, tw + 18 * u, 28 * u, col, 0.92, p.px(5))
            p.text(frame, lx + 9 * u, ly + 3 * u, label, "mono", p.px(18), INK)

    def card_size(self, scale):
        u = self.p.u
        w = (520 if self.W >= self.H else 500) * u * scale
        return w, 140 * u * scale

    def card_place(self, tid, box, boxes, plaques, bar, placed):
        """Beside its face, clear of the other faces, the labels, the bar and the cards placed before it."""
        W, H, u = self.W, self.H, self.p.u
        zones = [(b[0] - 10 * u, b[1] - 10 * u, b[2] + 20 * u, b[3] + 20 * u) for b in boxes] + plaques + [bar] + placed

        def rect_for(choice):
            pos, shift, scale = choice
            cw, ch = self.card_size(scale)
            gap = 34 * u
            x, y, w, h = box
            cx = {"r": x + w + gap, "l": x - gap - cw, "c": x + w / 2 - cw / 2}[pos[0]]
            cy = {"m": y + h / 2 - ch / 2, "t": y - gap - ch, "b": y + h + gap}[pos[1]] + shift * 40 * u
            return (cx, cy, cw, ch)

        def cost(r):
            c = sum(overlap(r, zz) for zz in zones) * 10
            inside = overlap(r, (0, 0, W, H))
            c += (r[2] * r[3] - inside) * 50
            return c

        old = self.place.get(tid)
        if old is not None:
            r = rect_for(old)
            if cost(r) == 0:
                return r
        best, best_cost = None, None
        for scale in (1.0, 0.82):
            for pos in ("rm", "lm", "rt", "lt", "rb", "lb", "ct", "cb"):
                for shift in (0, -1, 1, -2, 2):
                    choice = (pos, shift, scale)
                    r = rect_for(choice)
                    c = cost(r) + abs(shift) * 30 * u + (0 if scale == 1.0 else 5000 * u)
                    if best_cost is None or c < best_cost:
                        best, best_cost = choice, c
            if best_cost is not None and best_cost < 5000 * u:
                break
        self.place[tid] = best
        return rect_for(best)

    def card(self, frame, src, tid, a, box, since, rect):
        p, u = self.p, self.p.u
        show = smoothstep((since - CARD_AT_S) / 0.25)
        x, y, w, h = rect
        scale = h / (140 * u)
        slide = (1 - show) * 14 * u * (1 if x > box[0] else -1)
        x += slide
        r = p.px(14 * scale)
        col = EMERALD
        # The leader: from the card's nearer side to the nearest corner of the face's frame.
        bx, by, bw, bh = box
        cy = y + h / 2
        if x > bx + bw:
            start, end = (x, cy), (bx + bw, min(max(cy, by), by + bh))
        elif x + w < bx:
            start, end = (x + w, cy), (bx, min(max(cy, by), by + bh))
        else:
            sx = min(max(bx + bw / 2, x + 20 * u), x + w - 20 * u)
            start, end = ((sx, y + h) if y + h < by else (sx, y)), (bx + bw / 2, by if y + h < by else by + bh)
        elbow = (start[0] + (end[0] - start[0]) * 0.35, start[1])
        p.line(frame, start, elbow, col, p.px(1.5), 0.85 * show)
        p.line(frame, elbow, end, col, p.px(1.5), 0.85 * show)
        cv2.circle(frame, (int(end[0]), int(end[1])), p.px(3), col, -1, cv2.LINE_AA)
        p.glass(frame, x, y, w, h, r, 0.96 * show)
        p.ring(frame, x, y, w, h, r, col, p.px(1.6), show)
        # The live portrait, from the picture before the push-in; a small far head takes its shoulders with it.
        pad = 10 * u * scale
        side = int(h - 2 * pad)
        hx, hy, hw, hh = a["box"]
        small = hh < 0.07 * self.H
        span = max(hw, hh) * (3.2 if small else 1.7)
        cx, cy2 = hx + hw / 2, hy + hh / 2 + (hh * 0.9 if small else hh * 0.05)
        sx0 = int(max(0, min(self.W - span, cx - span / 2)))
        sy0 = int(max(0, min(self.H - span, cy2 - span / 2)))
        span = int(max(8, min(span, self.W, self.H)))
        crop = src[sy0:sy0 + span, sx0:sx0 + span]
        if crop.size and side > 4:
            thumb = cv2.resize(crop, (side, side), interpolation=cv2.INTER_CUBIC)
            if side / max(1, crop.shape[0]) > 2:
                thumb = cv2.addWeighted(thumb, 1.5, cv2.GaussianBlur(thumb, (0, 0), 1.2), -0.5, 0)
            rgba = np.dstack([thumb.astype(np.float32), p.mask(side, side, p.px(8 * scale))[:, :, 0] * 255])
            p.blit(frame, rgba, x + pad, y + pad, show)
            p.ring(frame, x + pad, y + pad, side, side, p.px(8 * scale), col, p.px(1.2), 0.8 * show)
        tx = x + pad * 2 + side
        n = self.order.get(self.root[tid], 0)
        pct = f"{a['score'] * 100:.1f}%"
        s = lambda v: p.px(v * scale)
        who = self.person(tid)
        if who:
            self.card_id(frame, who, a, x, y, w, tx, s, col, show)
            return
        p.text(frame, tx, y + s(14), f"BIOMETRIC SCAN // {pct}", "mono", s(17), col, show)
        name_w, name_h = p.text(frame, tx, y + s(36), f"TARGET {n:02d}", "bold", s(34), WHITE, show)
        orient = a["orient"]
        ow, oh = p.text_size(orient, "mono", s(15))
        cap_x, cap_y = tx + name_w + s(10), y + s(46)
        p.fill(frame, cap_x, cap_y, ow + s(16), s(24), col, 0.95 * show, s(12))
        p.text(frame, cap_x + s(8), cap_y + s(3), orient, "mono", s(15), INK, show)
        # A small radar mark, then how long it has been followed.
        ix, iy = int(tx + s(9)), int(y + s(98))
        if show > 0.5:
            cv2.circle(frame, (ix, iy), s(8), col, p.px(1.4), cv2.LINE_AA)
            cv2.circle(frame, (ix, iy), s(3), col, -1, cv2.LINE_AA)
            ang = since * 4.0
            cv2.line(frame, (ix, iy), (int(ix + math.cos(ang) * s(8)), int(iy + math.sin(ang) * s(8))), WHITE, p.px(1.2), cv2.LINE_AA)
        p.text(frame, tx + s(24), y + s(88), f"TRACK {self.root[tid]:03d} // {since:04.1f}s", "mono", s(18), WHITE, show)
        mesh = "FACE MESH 5PT" if a["kind"] == "face" else "POSE 17PT"
        p.text(frame, tx, y + s(114), f"{mesh} // LIVE", "mono", s(15), lerp_color(col, WHITE, 0.25), 0.8 * show)

    def person(self, tid):
        """The made-up profile of a target, by the order it was framed in; none outside the game mode."""
        if not self.people:
            return None
        return self.people[self.who.get(self.root[tid], 0)]

    def card_id(self, frame, who, a, x, y, w, tx, s, col, show):
        """The game card: a made-up name, age and Instagram handle, a verified mark and the match."""
        p = self.p
        room = x + w - tx - s(14)
        p.text(frame, tx, y + s(14), f"BIOMETRIC ID // MATCH {who['match']:.1f}%", "mono", s(17), col, show)
        age = f"AGE {who['age']}"
        aw, _ = p.text_size(age, "mono", s(15))
        size = 34
        while size > 18 and p.text_size(who["name"], "bold", s(size))[0] + s(10) + aw + s(16) > room:
            size -= 2
        name_w, _ = p.text(frame, tx, y + s(36) + s((34 - size) * 0.6), who["name"], "bold", s(size), WHITE, show)
        cap_x, cap_y = tx + name_w + s(10), y + s(46)
        p.fill(frame, cap_x, cap_y, aw + s(16), s(24), col, 0.95 * show, s(12))
        p.text(frame, cap_x + s(8), cap_y + s(3), age, "mono", s(15), INK, show)
        # An Instagram-like mark: a rounded square, a ring and a dot, then the handle.
        gx, gy, g = tx, y + s(84), s(18)
        if show > 0.5:
            rr = max(2, int(g * 0.3))
            pts = cv2.ellipse2Poly((0, 0), (rr, rr), 0, 0, 90, 15)
            ring = []
            for (cx, cy, a0) in ((gx + g - rr, gy + g - rr, 0), (gx + rr, gy + g - rr, 90), (gx + rr, gy + rr, 180), (gx + g - rr, gy + rr, 270)):
                ring += [(int(cx + q[0] * math.cos(math.radians(a0)) - q[1] * math.sin(math.radians(a0))), int(cy + q[0] * math.sin(math.radians(a0)) + q[1] * math.cos(math.radians(a0)))) for q in pts]
            cv2.polylines(frame, [np.array(ring, np.int32)], True, WHITE, p.px(1.4), cv2.LINE_AA)
            cv2.circle(frame, (int(gx + g / 2), int(gy + g / 2)), max(2, int(g * 0.24)), WHITE, p.px(1.4), cv2.LINE_AA)
            cv2.circle(frame, (int(gx + g * 0.77), int(gy + g * 0.23)), max(1, p.px(1.3)), WHITE, -1, cv2.LINE_AA)
        p.text(frame, tx + s(26), y + s(83), f"@{who['ig']}", "mono", s(18), WHITE, show)
        # The verified mark: a filled badge with a tick.
        vx, vy, r = int(tx + s(8)), int(y + s(121)), s(7)
        if show > 0.5:
            cv2.circle(frame, (vx, vy), r, col, -1, cv2.LINE_AA)
            cv2.polylines(frame, [np.array([(vx - r * 0.45, vy), (vx - r * 0.1, vy + r * 0.38), (vx + r * 0.5, vy - r * 0.35)], np.int32)], False, INK, max(1, p.px(1.6)), cv2.LINE_AA)
        p.text(frame, tx + s(22), y + s(113), "IG PROFILE VERIFIED", "mono", s(15), lerp_color(col, WHITE, 0.25), 0.9 * show)

    def top_bar(self, frame, t, rng, count, bar):
        p, u = self.p, self.p.u
        local = max(0.0, t - rng[0])
        x, y, w, h = bar
        text = f"BIO-SCAN v4.2 // TARGETS: {count:02d} // {int(local // 60)}:{local % 60:05.2f}"
        tw, th = p.text_size(text, "mono", p.px(22))
        w = tw + 56 * u
        p.fill(frame, x, y, w, h, DARK, 0.62, p.px(8))
        p.ring(frame, x, y, w, h, p.px(8), GREEN, p.px(1), 0.5)
        pulse = 0.35 + 0.65 * (0.5 + 0.5 * math.sin(t * 2 * math.pi * 1.4))
        c = (int(x + 22 * u), int(y + h / 2))
        g = p.px(14)
        y0, x0 = max(0, c[1] - g), max(0, c[0] - g)
        roi = frame[y0:c[1] + g, x0:c[0] + g]
        glow = roi.copy()
        cv2.circle(glow, (c[0] - x0, c[1] - y0), p.px(11), GREEN, -1, cv2.LINE_AA)
        roi[:] = cv2.addWeighted(glow, 0.25 * pulse, roi, 1 - 0.25 * pulse, 0)
        cv2.circle(frame, c, p.px(6), lerp_color(DARK, GREEN, pulse), -1, cv2.LINE_AA)
        p.text(frame, x + 40 * u, y + (h - th) / 2, text, "mono", p.px(22), WHITE)


# ---------- sound ----------

def sfx_scan():
    n = int(0.16 * SR)
    t = np.arange(n) / SR
    f = 900 + (2600 - 900) * (t / 0.16) ** 0.7
    env = (1 - np.exp(-t / 0.004)) * np.exp(-t / 0.06)
    noise = np.random.default_rng(7).standard_normal(n) * 0.06
    return (np.sin(2 * np.pi * np.cumsum(f) / SR) + noise) * env


def sfx_lock():
    out = np.zeros(int(0.16 * SR))
    for start, freq, dur in ((0.0, 1320, 0.05), (0.055, 1760, 0.09)):
        n = int(dur * SR)
        t = np.arange(n) / SR
        env = (1 - np.exp(-t / 0.003)) * np.exp(-t / (dur / 2.5))
        tone = np.sin(2 * np.pi * freq * t) + 0.3 * np.sin(2 * np.pi * freq * 2 * t)
        i = int(start * SR)
        out[i:i + n] += tone[: len(out) - i] * env[: len(out) - i] * 0.8
    return out


def write_sfx(path, events, seconds):
    track = np.zeros(int(math.ceil(seconds * SR)) + SR // 4)
    sounds = {"scan": sfx_scan(), "lock": sfx_lock()}
    for at, kind in events:
        s = sounds[kind]
        i = int(at * SR)
        if 0 <= i < len(track):
            track[i:i + len(s)] += s[: len(track) - i]
    track = np.clip(track * SFX_GAIN / max(1e-9, max(np.abs(sounds["scan"]).max(), np.abs(sounds["lock"]).max())), -1, 1)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((track * 32767).astype("<i2").tobytes())


# ---------- the run ----------

def reader(args):
    fps = Fraction(args.fps)
    seconds = args.to - args.frm
    cmd = [args.ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-ss", f"{args.frm:.6f}", "-i", args.input, "-t", f"{seconds:.6f}",
           "-map", "0:v:0", "-an", "-vf", f"fps={fps},scale=in_color_matrix={args.matrix}:in_range={args.range}:flags=bicubic,format=bgr24",
           "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=10 ** 7)
    size = args.width * args.height * 3
    i = 0
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield i, np.frombuffer(buf, np.uint8).reshape(args.height, args.width, 3)
            i += 1
    finally:
        proc.stdout.close()
        err = proc.stderr.read().decode("utf8", "replace")
        if proc.wait() != 0 and i == 0:
            raise RuntimeError(f"ffmpeg did not give frames: {err.strip()[-300:]}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ffmpeg", required=True)
    ap.add_argument("--input", required=True)
    ap.add_argument("--from", dest="frm", type=float, required=True)
    ap.add_argument("--to", type=float, required=True)
    ap.add_argument("--ranges", required=True, help="JSON [[startS, endS], ...] in seconds of the whole video")
    ap.add_argument("--fps", required=True)
    ap.add_argument("--width", type=int, required=True)
    ap.add_argument("--height", type=int, required=True)
    ap.add_argument("--matrix", default="bt709")
    ap.add_argument("--range", default="tv")
    ap.add_argument("--tags", default="[]", help="JSON list of extra ffmpeg output options for colour tags")
    ap.add_argument("--crf", default="16")
    ap.add_argument("--preset", default="veryfast")
    ap.add_argument("--timescale", default="")
    ap.add_argument("--zoom", type=int, default=1)
    ap.add_argument("--models", required=True)
    ap.add_argument("--font-mono", required=True)
    ap.add_argument("--font-bold", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sfx", required=True)
    ap.add_argument("--people", default="[]", help="JSON [{name, age, ig, match}]: made-up profiles for game characters")
    args = ap.parse_args()
    cv2.setNumThreads(max(1, (cv2.getNumberOfCPUs() or 2) - 1))

    fps = float(Fraction(args.fps))
    ranges = [(float(s), float(e)) for s, e in json.loads(args.ranges)]
    seconds = args.to - args.frm
    total = max(1, int(round(seconds * fps)))
    active = lambda t: next(((s, e) for s, e in ranges if s - 1e-6 <= t < e), None)

    # 1. Where the people are: every frame looked at for cuts, a detector pass a few times a second and after a cut.
    det = Detector(args.models, args.width, args.height)
    every = max(1, round(fps / DETECT_HZ))
    steps, cuts, prev, last_i, last_rng = [], [], None, -10 ** 9, None
    for i, frame in reader(args):
        t = args.frm + i / fps
        rng = active(t)
        if rng is None:
            prev = None
            continue
        small = cv2.cvtColor(cv2.resize(frame, (96, 54), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY).astype(np.int16)
        cut = prev is not None and float(np.abs(small - prev).mean()) > CUT_DIFF
        prev = small
        if cut or rng != last_rng:
            cuts.append(t)
        if cut or rng != last_rng or i - last_i >= every:
            steps.append((t, det.detect(frame)))
            last_i, last_rng = i, rng
        if i % 10 == 0:
            say("P detect", f"{min(1.0, i / total):.3f}")
    tracks = link(steps, cuts)
    step_s = every / fps

    # Who is shown at each step: at most four on a wide frame, three on a tall one, those already shown keep their place.
    most = 4 if args.width >= args.height else 3
    shown_steps, was = [], []
    for t, _ in steps:
        here = [(tr, track_at(tr, t, step_s * 0.6)) for tr in tracks]
        here = [(tr, a) for tr, a in here if a is not None]
        here.sort(key=lambda x: (0 if x[0].id in was else 1, -x[1]["box"][2] * x[1]["box"][3] * x[0].score))
        here = [tr for tr, _ in here]
        was = [tr.id for tr in here[:most]]
        shown_steps.append((t, was))

    # The sound: a scan when a target is first framed, a lock when its card comes in.
    hud = Hud(args, tracks, shown_steps, step_s)
    if os.environ.get('BIOHUD_DEBUG'):
        say('DEBUG', json.dumps({'cuts': [round(c, 2) for c in cuts], 'tracks': [[tr.id, len(tr.pts), round(tr.pts[0][0], 2), round(tr.pts[-1][0], 2)] for tr in tracks], 'since': {k: round(v, 2) for k, v in hud.since.items()}}))
        return
    events = []
    for tid, at in hud.since.items():
        rng = active(at)
        if rng is None:
            continue
        events.append((at - args.frm, "scan"))
        if at + CARD_AT_S < rng[1]:
            events.append((at + CARD_AT_S - args.frm, "lock"))
    events.sort()

    # 2. The piece drawn and written.
    enc = [args.ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{args.width}x{args.height}",
           "-framerate", args.fps, "-i", "pipe:0", "-an", "-vf", f"scale=out_color_matrix={args.matrix}:out_range={args.range}:flags=bicubic,format=yuv420p",
           "-c:v", "libx264", "-preset", args.preset, "-crf", args.crf, "-profile:v", "high", "-x264-params", "repeat-headers=1",
           *json.loads(args.tags), *(["-video_track_timescale", args.timescale] if args.timescale else []), "-movflags", "+faststart", args.out]
    writer = subprocess.Popen(enc, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    written = 0
    try:
        for i, frame in reader(args):
            t = args.frm + i / fps
            rng = active(t)
            out = hud.draw(frame, t, rng, 1 / fps) if rng is not None else frame
            writer.stdin.write(np.ascontiguousarray(out).tobytes())
            written += 1
            if i % 10 == 0:
                say("P draw", f"{min(1.0, i / total):.3f}")
    finally:
        writer.stdin.close()
        err = writer.stderr.read().decode("utf8", "replace")
        code = writer.wait()
    if code != 0 or written == 0:
        raise RuntimeError(f"ffmpeg did not write the piece: {err.strip()[-300:]}")
    if events:
        write_sfx(args.sfx, events, seconds)
    say("DONE", json.dumps({"frames": written, "targets": len(hud.since), "events": len(events), "sfx": bool(events)}))


if __name__ == "__main__":
    try:
        main()
    except Exception as err:  # noqa: BLE001 - the server shows the last line
        print(f"ERROR {type(err).__name__}: {err}", file=sys.stderr, flush=True)
        sys.exit(1)
