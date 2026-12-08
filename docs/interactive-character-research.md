# 인터랙티브 캐릭터 조사 메모 (2026-10-24)

목표: 터치하면 반응하는 캐릭터를 앱에 넣을 수 있는지 확인. 연산은 가볍게, 모션은 미리 만들어 둔 것을 재생.

## 결론
- **3D(MMD)**: 기술적으로 가능. 브라우저에서 three.js `MMDLoader`로 프로토타입 동작 확인함 (머리 클릭 = 끄덕임, 몸 클릭 = VMD 춤, 끝나면 idle 복귀). 다만 샘플 모델이 조잡하고 라이선스 문제가 있어 **채택 안 함**.
- **2D 파츠 분리 방식**: 이쪽으로 진행. 병목이었던 "파츠 분리된 에셋"을 AI로 해결할 수 있는 모델이 이미 있음.

## 2D 방식 개요
일러스트를 파츠(눈, 입, 머리카락, 팔 등)로 나누고 파츠별로 변형해 움직이는 것처럼 보이게 함. 영상보다 가볍고 일러스트 느낌이 유지됨. 시점 회전은 불가.

| 방식 | 설명 | Flutter 지원 |
|---|---|---|
| 직접 구현 | 파츠 PNG를 `Transform`/`CustomPainter`로 움직임. sin 함수로 호흡, 깜빡임, 머리카락 흔들림 | 가장 쉬움 |
| Rive | 뼈대, 메시, 상태 머신을 에디터에서 제작 | 공식 지원 우수 |
| Spine | 2D 뼈대 애니메이션. 에디터 유료 | `spine_flutter` 런타임 |
| Live2D | 메시 변형. 상업 라이선스 필요 | 공식 Flutter SDK 없음 |

## 파츠 분해 AI 모델

### 1. See-through (1순위)
- 애니 일러스트 1장 → 최대 23레이어 PSD (머리카락, 얼굴, 눈 좌우, 옷, 액세서리 등) + 그리는 순서 추정.
- 가려진 부분(머리카락 뒤 얼굴, 옷 밑 몸)을 생성해서 채움. 파츠를 움직여도 구멍이 안 생김.
- 상용 Live2D 모델에서 학습 데이터를 자동 구성. SIGGRAPH 2026 논문 (arXiv:2602.03749).
- 모델 3개, 약 14GB (HuggingFace). GPU 필요.
- 코드: https://github.com/shitagaki-lab/see-through
- ComfyUI 플러그인: https://github.com/jtydhr88/ComfyUI-See-through (눈/귀/손 좌우 분리, 앞/뒤 머리 분리)
- 사용기 (설치와 한계): https://lilting.ch/en/articles/see-through-anime-layer-decomposition

### 2. Qwen-Image-Layered
- 이미지 1장 → 여러 RGBA 레이어. 범용 모델이라 캐릭터 파츠 품질은 미확인.
- https://github.com/QwenLM/Qwen-Image-Layered

### 3. anime-part-split
- FLUX LoRA 방식. 제작자 설명상 품질 보통, 수작업 보정 필요.
- https://huggingface.co/tsunehimatoi/anime-part-split

### 4. 웹 서비스
- https://live2dlayer.com/ , https://www.imagetolayers.com/character-to-layers/live2d
- 레이어 이미지만 제공, 메시/리깅 데이터는 없음.

## 한계
- 가려진 부분은 복원이 아니라 **생성**이라 틀릴 수 있음.
- 파츠 PNG까지만 나옴. 고개 돌리기 등 메시 변형/리깅은 별도 작업.
- 위 모델 품질은 직접 돌려 보지 못함 (검색 자료 기준). 실제로 한 장 돌려 봐야 판단 가능.

## 내일 할 일 (워크스테이션, NVIDIA GPU)
1. SD로 캐릭터 일러스트 1장 생성. 정면, 전신 또는 상반신, 단순한 배경, 팔이 몸에서 떨어진 포즈가 분해에 유리할 것으로 예상.
2. See-through 실행 (ComfyUI 플러그인이 접근하기 쉬움). 모델 14GB 다운로드 시간 감안.
3. 결과 PSD에서 파츠 PNG 추출. 레이어 수, 경계 품질, 가려진 부분 채움 상태 확인.
4. 쓸 만하면 Flutter 프로토타입: 호흡, 깜빡임(눈 파츠 교체), 머리카락 흔들림, 터치 시 표정/동작 변화.
5. 판단 기준: 파츠를 움직였을 때 빈 구멍이나 어색한 경계가 눈에 띄는가.

## 참고: 3D 프로토타입
- 위치: 임시 폴더 scratchpad의 `mmd/index.html` (저장소에는 없음, 세션 종료 시 사라질 수 있음).
- three.js r160 예제의 미쿠 모델과 wavefile 모션을 사용. 라이선스상 앱 번들 불가로 판단.
- 3D를 다시 보게 되면 glTF/VRM 변환 경로(Blender mmd_tools)와 라이선스 명확한 모델을 먼저 확보할 것.
