import numpy as np, onnxruntime as ort
from PIL import Image
src = Image.open('/mnt/user-data/uploads/844a317a-image.jpg').convert('RGB')
W, H = src.size
so = ort.SessionOptions(); so.intra_op_num_threads = 4
def sess(m): return ort.InferenceSession(m, so, providers=['CPUExecutionProvider'])
def prep(im, size, mean, std):
    a = np.asarray(im.resize(size, Image.BICUBIC), dtype=np.float32) / 255.0
    a = (a - mean) / std
    return a.transpose(2, 0, 1)[None].astype(np.float32)
imn = (np.array([0.485, 0.456, 0.406]), np.array([0.229, 0.224, 0.225]))

# depth (full frame, plus a horizontal-flip pass averaged for stability)
d = sess('models/depth_anything_v2_vitb.onnx')
outs = []
for flip in (False, True):
    im = src.transpose(Image.FLIP_LEFT_RIGHT) if flip else src
    o = d.run(None, {'l_x_': prep(im, (518, 518), *imn)})[0][0]
    if flip: o = o[:, ::-1]
    outs.append(o)
dep = np.mean(outs, 0)
dep = (dep - dep.min()) / (dep.max() - dep.min())
Image.fromarray((dep * 65535).astype(np.uint16)).resize((W, H), Image.BICUBIC).save('depth_full16.png')
np.save('depth518.npy', dep)

# family crop pass for finer detail on the people
box = (int(W * 0.28), int(H * 0.1), int(W * 0.72), int(H * 0.98))
crop = src.crop(box)
o = d.run(None, {'l_x_': prep(crop, (518, 518), *imn)})[0][0]
np.save('depth_crop.npy', o); np.save('crop_box.npy', np.array(box))

# person segmentation
u = sess('models/u2net_human_seg.onnx')
m = u.run(None, {'input.1': prep(src, (320, 320), *imn)})[0][0, 0]
m = (m - m.min()) / (m.max() - m.min())
Image.fromarray((m * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR).save('mask_human.png')
s = sess('models/isnet-general-use.onnx')
a = np.asarray(src.resize((1024, 1024), Image.BILINEAR), dtype=np.float32) / 255.0
a = (a - 0.5) / 1.0
m2 = s.run(None, {'input_image': a.transpose(2, 0, 1)[None].astype(np.float32)})[0][0, 0]
m2 = (m2 - m2.min()) / (m2.max() - m2.min())
Image.fromarray((m2 * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR).save('mask_isnet.png')
print('ok')
