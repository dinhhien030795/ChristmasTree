# Family photo diorama assets

Offline pipeline that turns the family photograph into the 2.5D layers in `private/family/`
(git-ignored: the repository is public and the photo is personal). `npm run build:family` copies them into the family build.
Run in order (Python 3, numpy, pillow, opencv-python-headless, onnxruntime):

1. `run_models.py`: Depth Anything V2 (vitb ONNX) depth, U²-Net human + ISNet masks.
2. `build_assets.py`: aligned/refined disparity, masks.png (warm-light mask), photo.jpg, bg layer.
3. `matte.py`: soft alpha matte of the four people (polygon + ISNet + guided filter).
4. `layers.py`: family depth (extended past the hair edge), set depth + photo with the family inpainted.
5. `refine_env.py`: repaints the set layer so the real photo reaches right up to the people.

Models are from GitHub releases: fabio-sim/Depth-Anything-ONNX v2.0.0 and danielgatis/rembg v0.0.0.
Edit the source photo path at the top of each script.
