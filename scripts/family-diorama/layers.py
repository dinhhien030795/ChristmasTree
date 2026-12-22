import numpy as np, cv2
from PIL import Image
OUT = 'private/family'
src = Image.open('/mnt/user-data/uploads/844a317a-image.jpg').convert('RGB')
DW, DH = 1024, 683
def load16(p):
    a = np.asarray(Image.open(p).convert('RGB'), np.uint32)
    return ((a[..., 0] << 8) | a[..., 1]).astype(np.float32) / 65535
def save16(arr, path):
    v = (np.clip(arr, 0, 1) * 65535).astype(np.uint32)
    rgb = np.zeros(arr.shape + (3,), np.uint8); rgb[..., 0] = v >> 8; rgb[..., 1] = v & 255
    Image.fromarray(rgb).save(path)
disp = load16(f'{OUT}/depth.png')
matte2k = np.asarray(Image.open('matte.png'), np.float32) / 255
matte = cv2.resize(matte2k, (DW, DH), interpolation=cv2.INTER_AREA)

# family depth: trust only the solid core, extend it outwards so soft hair edges sit at the family's depth
core = cv2.erode((matte > 0.5).astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
fd = np.where(core, disp, 0).astype(np.float32)
ext = fd.copy()
for _ in range(12):
    dil = cv2.dilate(ext, np.ones((7, 7), np.uint8))
    ext = np.where(core, fd, np.maximum(ext, dil))
fam_d = np.where(core, disp, ext)
fam_d = cv2.GaussianBlur(fam_d, (0, 0), 1.2)
fam_d = np.where(core, cv2.GaussianBlur(disp, (0, 0), 0.8), fam_d)
save16(fam_d, f'{OUT}/depth_f.png')

# environment depth + photo with the family removed
hole = cv2.dilate((matte > 0.02).astype(np.uint8), np.ones((13, 13), np.uint8))
env_d = cv2.inpaint(disp.astype(np.float32), hole, 15, cv2.INPAINT_TELEA)
save16(env_d, f'{OUT}/depth_b.png')
big = np.asarray(src.resize((2048, 1365), Image.LANCZOS))
hole2k = cv2.resize(hole, (2048, 1365), interpolation=cv2.INTER_NEAREST)
small = cv2.resize(big, (1024, 683), interpolation=cv2.INTER_AREA)
inp = cv2.inpaint(cv2.cvtColor(small, cv2.COLOR_RGB2BGR), hole, 18, cv2.INPAINT_TELEA)
inp = cv2.cvtColor(cv2.GaussianBlur(inp, (0, 0), 1.5), cv2.COLOR_BGR2RGB)
inp2k = cv2.resize(inp, (2048, 1365), interpolation=cv2.INTER_CUBIC)
m = cv2.GaussianBlur(hole2k.astype(np.float32), (0, 0), 3)[..., None]
env = (big * (1 - m) + inp2k * m).astype(np.uint8)
Image.fromarray(env).save(f'{OUT}/envphoto.jpg', quality=86)
Image.fromarray((matte2k * 255).astype(np.uint8)).save(f'{OUT}/matte.png', optimize=True)
import os; os.remove(f'{OUT}/depth.png')
