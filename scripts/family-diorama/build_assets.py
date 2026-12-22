import numpy as np, cv2
from PIL import Image, ImageFilter
OUT = 'private/family'
import os; os.makedirs(OUT, exist_ok=True)
src = Image.open('/mnt/user-data/uploads/844a317a-image.jpg').convert('RGB')
W, H = src.size
DW, DH = 1024, 683

# ---- depth: full pass + finer family-crop pass aligned by least squares ----
full = cv2.resize(np.load('depth518.npy').astype(np.float32), (DW, DH), interpolation=cv2.INTER_CUBIC)
box = np.load('crop_box.npy'); crop = np.load('depth_crop.npy').astype(np.float32)
x0, y0, x1, y1 = [int(round(v * DW / W)) if i % 2 == 0 else int(round(v * DH / H)) for i, v in enumerate(box)]
c = cv2.resize(crop, (x1 - x0, y1 - y0), interpolation=cv2.INTER_CUBIC)
ref = full[y0:y1, x0:x1]
A = np.stack([c.ravel(), np.ones(c.size)], 1)
a, b = np.linalg.lstsq(A, ref.ravel(), rcond=None)[0]
c = c * a + b
fy = np.minimum(np.arange(y1 - y0), np.arange(y1 - y0)[::-1])[:, None]
fx = np.minimum(np.arange(x1 - x0), np.arange(x1 - x0)[::-1])[None, :]
feather = np.clip(np.minimum(fx, fy) / 40.0, 0, 1)
disp = full.copy()
disp[y0:y1, x0:x1] = ref * (1 - feather) + c * feather
disp = (disp - disp.min()) / (disp.max() - disp.min())
disp = cv2.bilateralFilter(disp.astype(np.float32), 7, 0.03, 5)
def save16(arr, path):
    v = np.clip(arr, 0, 1) * 65535
    v = v.astype(np.uint32)
    rgb = np.zeros(arr.shape + (3,), np.uint8)
    rgb[..., 0] = v >> 8; rgb[..., 1] = v & 255
    Image.fromarray(rgb).save(path, optimize=False)
save16(disp, f'{OUT}/depth.png')

# ---- background layer: push near things back, inpaint their colours ----
k = 61
bgd = cv2.erode(disp, np.ones((k, k), np.uint8))           # farthest value nearby
bgd = cv2.GaussianBlur(bgd, (0, 0), 18)
bgd = np.minimum(bgd, disp)
BW, BH = 512, 341
small = np.asarray(src.resize((BW, BH), Image.LANCZOS))
fgmask = ((disp - bgd) > 0.05).astype(np.uint8) * 255
fgmask = cv2.dilate(cv2.resize(fgmask, (BW, BH), interpolation=cv2.INTER_NEAREST), np.ones((7, 7), np.uint8))
bg = cv2.inpaint(cv2.cvtColor(small, cv2.COLOR_RGB2BGR), fgmask, 12, cv2.INPAINT_TELEA)
bg = cv2.GaussianBlur(bg, (0, 0), 2.0)
Image.fromarray(cv2.cvtColor(bg, cv2.COLOR_BGR2RGB)).resize((1024, 683), Image.BICUBIC).save(f'{OUT}/bg.jpg', quality=82)
save16(cv2.resize(bgd, (256, 171), interpolation=cv2.INTER_AREA), f'{OUT}/bgdepth.png')

# ---- family weight mask (R) + warm glow mask (G) ----
hm = np.asarray(Image.open('mask_human.png').convert('L').resize((512, 341), Image.BILINEAR), np.float32) / 255
im = np.asarray(Image.open('mask_isnet.png').convert('L').resize((512, 341), Image.BILINEAR), np.float32) / 255
yy, xx = np.mgrid[0:341, 0:512]
region = ((xx > 512 * 0.33) & (xx < 512 * 0.68) & (yy > 341 * 0.12)).astype(np.float32)
fam = np.clip(np.maximum(hm, im * region * (hm > 0.05)), 0, 1)
fam = cv2.GaussianBlur(fam, (0, 0), 2)
hsv = cv2.cvtColor(small, cv2.COLOR_RGB2HSV).astype(np.float32)
h, s, v = hsv[..., 0] * 2, hsv[..., 1] / 255, hsv[..., 2] / 255
glow = np.clip((v - 0.72) / 0.2, 0, 1) * np.clip((s - 0.25) / 0.3, 0, 1) * ((h > 25) & (h < 60))
glow = cv2.GaussianBlur(glow.astype(np.float32), (0, 0), 3)
glow = np.clip(glow * 1.6, 0, 1)
mk = np.zeros((341, 512, 3), np.uint8)
mk[..., 0] = (fam * 255).astype(np.uint8); mk[..., 1] = (glow * 255).astype(np.uint8)
Image.fromarray(mk).save(f'{OUT}/masks.png')

# ---- colour photo ----
src.resize((2048, 1365), Image.LANCZOS).save(f'{OUT}/photo.jpg', quality=88)
print('a,b', a, b)
