# Models

`face_detection_yunet_2023mar.onnx`: YuNet face detector from OpenCV Zoo
(https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet), MIT licence.
Used by Face Scan in the tab "Видео" through onnxruntime-node. SHA-256 starts with `8f2383e4dd3cfbb4553e`.

`yolov8n-pose.onnx`: YOLOv8n-pose from Ultralytics (official weights `yolov8n-pose.pt`, release v8.4.0 of
github.com/ultralytics/assets), exported here with `yolo export format=onnx imgsz=640 opset=12`. AGPL-3.0 licence.
Used by the BIO-SCAN HUD (`apps/server/hud/biohud.py`) to find people far away, at night, in profile and from the back.
SHA-256 starts with `090e138cd4f46abc3758`.
