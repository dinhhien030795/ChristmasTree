"""Set layer: keep the real photo right up to the people, and paint only what they hide."""
import cv2
import numpy as np

OUT = 'private/family'
photo = cv2.imread(f'{OUT}/photo.jpg')
matte = cv2.imread(f'{OUT}/matte.png', cv2.IMREAD_GRAYSCALE)
h, w = matte.shape

hidden = cv2.dilate((matte > 20).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)))
# the hidden area is large and only its rim is ever seen, so a quarter-size fill is enough
small = (w // 4, h // 4)
fill = cv2.inpaint(cv2.resize(photo, small, interpolation=cv2.INTER_AREA), (cv2.resize(hidden, small) > 0).astype(np.uint8) * 255, 6, cv2.INPAINT_TELEA)
fill = cv2.resize(cv2.GaussianBlur(fill, (0, 0), 1.2), (w, h), interpolation=cv2.INTER_CUBIC)
# feather inwards only: outside the hidden area every pixel is the photograph
inner = cv2.erode(hidden, np.ones((3, 3), np.uint8))
a = cv2.GaussianBlur(inner, (0, 0), 2.5)[..., None].astype(np.float32) / 255
a[hidden == 0] = 0
cv2.imwrite(f'{OUT}/envphoto.jpg', (photo * (1 - a) + fill * a).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 91])
