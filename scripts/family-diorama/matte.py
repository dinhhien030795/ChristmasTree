import numpy as np, cv2
from PIL import Image, ImageDraw
src = Image.open('/mnt/user-data/uploads/844a317a-image.jpg').convert('RGB')
W, H = src.size
MW, MH = 2048, 1365
isn = np.asarray(Image.open('mask_isnet.png').convert('L').resize((MW, MH), Image.BILINEAR), np.float32) / 255
hum = np.asarray(Image.open('mask_human.png').convert('L').resize((MW, MH), Image.BILINEAR), np.float32) / 255
# generous polygon around the four people (fractions of the photo), excluding sign + bauble
poly = [(0.505, 0.15), (0.545, 0.135), (0.585, 0.17), (0.6, 0.27), (0.625, 0.3), (0.648, 0.42), (0.668, 0.47), (0.67, 0.52), (0.645, 0.6),
        (0.62, 0.62), (0.6, 0.78), (0.585, 0.88), (0.565, 0.9), (0.545, 0.87), (0.53, 0.8), (0.51, 0.82), (0.47, 0.95),
        (0.4, 0.97), (0.355, 0.93), (0.33, 0.72), (0.36, 0.6), (0.37, 0.5), (0.405, 0.45), (0.415, 0.37), (0.445, 0.34),
        (0.475, 0.33), (0.5, 0.3), (0.495, 0.2)]
pm = Image.new('L', (MW, MH), 0)
ImageDraw.Draw(pm).polygon([(x * MW, y * MH) for x, y in poly], fill=255)
pm = np.asarray(pm, np.float32) / 255
region = np.maximum(pm, cv2.dilate((hum > 0.5).astype(np.float32), np.ones((25, 25), np.uint8)) * pm.max())
region = cv2.GaussianBlur(cv2.dilate(pm, np.ones((31, 31), np.uint8)), (0, 0), 6)
alpha = np.clip(np.maximum(isn, hum * 0.0) * region, 0, 1)

# guided filter on the photo for hair-level edges
def box(a, r): return cv2.boxFilter(a, -1, (2 * r + 1, 2 * r + 1))
I = np.asarray(src.resize((MW, MH), Image.LANCZOS), np.float32).mean(2) / 255
def guided(I, p, r, eps):
    mI, mp = box(I, r), box(p, r)
    cov = box(I * p, r) - mI * mp
    var = box(I * I, r) - mI * mI
    a = cov / (var + eps); b = mp - a * mI
    return box(a, r) * I + box(b, r)
alpha = np.clip(guided(I, alpha, 6, 1e-3), 0, 1)
alpha = np.clip((alpha - 0.05) / 0.35, 0, 1)
Image.fromarray((alpha * 255).astype(np.uint8)).save('matte.png')
prev = np.asarray(src.resize((MW, MH)), np.float32) / 255
bgc = np.array([0.1, 0.9, 0.2])
comp = prev * alpha[..., None] + bgc * (1 - alpha[..., None])
Image.fromarray((comp * 255).astype(np.uint8)).resize((1024, 683)).save('/tmp/matte_prev.jpg', quality=85)
