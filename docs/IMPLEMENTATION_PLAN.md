# Kế hoạch triển khai: cảm giác "điều khiển Voltron rút Blazing Sword và chém"

Nhánh: `feat/voltron-feel`. Không commit, không push; kiểm soát viên sẽ làm việc đó.

## Mục tiêu trải nghiệm

1. Gươm bám chắc vào bàn tay và vào thế giới thật (video nằm trong cảnh WebGL, rung/loé sáng tác động cả hình camera, ánh gươm hắt lên người).
2. Khoảnh khắc thành hình là một "cú nổ" dài 0,8–1 giây, không phải đổi hình trong một khung.
3. Nhát chém có hậu quả: khựng hình, vết chém phát sáng, sóng xung kích, tiếng chém khác nhau mỗi lần.
4. Người đứng cách màn hình 1–2 m, hai tay bận, vẫn hiểu phải làm gì.

## Quy tắc chung cho mọi agent

- Chỉ sửa các file mình sở hữu (bảng dưới). Cần đổi file của người khác thì KHÔNG sửa, ghi vào báo cáo cuối.
- `src/types.ts` và `src/themes.ts` là hợp đồng dùng chung, kiểm soát viên đã cập nhật. Đọc kỹ trước khi làm. Không sửa.
- Ba agent khác đang sửa song song. `npx tsc --noEmit` có thể báo lỗi ở file không phải của bạn; chỉ chịu trách nhiệm cho lỗi trong file của mình, và phải hết lỗi ở đó.
- Mọi toạ độ trong `GestureFrame` là px màn hình, Y hướng xuống. Cảnh Three.js dùng Y hướng lên (`worldY = height - screenY`).
- Mọi chuyển động, làm mượt, tốc độ sinh hạt phải theo `dt`, không theo số khung hình.
- Không thêm thư viện mới. Không dùng âm thanh, hình ảnh, nhạc có bản quyền; mọi thứ tổng hợp bằng mã.
- Chú thích trong mã ngắn gọn, chỉ nói lý do. Không viết tài liệu mới.
- Không khởi động dev server mới (đã có một cái chạy ở cổng 5173). Không mở trình duyệt.
- Báo cáo cuối: đã làm gì theo từng mục, mục nào chưa làm hoặc làm một phần và vì sao, điều gì chưa kiểm chứng được.

| Agent | File sở hữu |
|---|---|
| A. Cử chỉ | `src/gestureEngine.ts` |
| B. Âm thanh | `src/soundEngine.ts` |
| C. Hình ảnh | `src/webglVfxEngine.ts`, `src/shaders.ts` |
| D. Giao diện và ghép nối | `src/main.ts`, `index.html`, `src/style.css` |

`src/vfxEngine.ts` là bản 2D cũ không còn dùng; không ai đụng vào.

## API công khai phải đúng chữ ký (D gọi, A/B/C cài)

```ts
// A — GestureEngine
init(onProgress?: (stage: 'wasm' | 'model') => void): Promise<void>
reset(): void
setSwordHand(side: 'right' | 'left'): void          // tay thuận cầm gươm, mặc định 'right'
process(video, timestampMs, dt, width, height): GestureFrame

// B — SoundEngine
init(): void
setEnabled(enabled: boolean): void
setVersion(version: AppVersion): void
suspend(): void                                      // tab ẩn: tắt tiếng nền ngay
resume(): void
updateContinuous(state: SwordState, chargeProgress: number, drawProgress: number, swingNorm: number, pan: number): void  // pan -1..1
playChargeStart(): void          // gồm cả tiếng khớp kim loại khi 2 tay chạm
playChargeReady(): void
playChargeFizzle(): void
playDrawStart(): void
playReadyLock(): void
playSwordFormed(): void
playHeavySlash(power: number, pan: number): void     // power 1..2
playDismiss(): void
getRecordingStream(): MediaStream | null             // tiếng đầu ra để ghi hình

// C — WebGLVfxEngine
constructor(canvas: HTMLCanvasElement)
setVideo(video: HTMLVideoElement): void
setCinematic(enabled: boolean): void                 // làm tối + vignette hình camera
setLionsEnabled(enabled: boolean): void
resize(width: number, height: number): void
triggerEvent(event: SwordEvent, frame: GestureFrame, theme: ThemeConfig): void
updateAndRender(dt: number, frame: GestureFrame, theme: ThemeConfig): void
```

## A. Cử chỉ (`gestureEngine.ts`)

Điền đủ mọi trường mới của `GestureFrame`/`HandPoint` trong `types.ts`.

1. **Giữ danh tính tay cầm gươm.** Ở READY_LOCK và WIELDING, tay cầm gươm là tay gần vị trí chuôi của khung trước nhất, không phải "tay nằm bên phải màn hình". Vung gươm vượt qua tay kia không được làm gươm đổi tay. `rightHand` trong frame = tay cầm gươm, `leftHand` = tay còn lại. `setSwordHand('left')` đảo vai trò ở IDLE/CHARGING/DRAWING (chuôi ở tay bên trái màn hình).
2. **Ngưỡng theo cỡ bàn tay.** Khoảng cách chạm, bắt đầu kéo, kéo đủ tính theo bội số của `refScale` (độ dài cổ tay → gốc ngón giữa, trung bình hai tay, làm mượt), có chặn trên theo màn hình để luôn với tới được. Đặt hằng số có tên ở đầu file. Vùng trễ giữa "chạm" và "bắt đầu kéo" phải đủ rộng (tối thiểu ~30%).
3. **Tụ năng lượng là một bước thật.** `chargeProgress` bắt đầu từ 0, đầy sau khoảng 0,7 giây giữ hai tay chạm. Đầy thì phát `CHARGE_READY` một lần. Chỉ chuyển sang DRAWING khi đã đầy. Kéo tay ra trước khi đầy → phát `CHARGE_FIZZLE`, về IDLE. Giữ khoảng ân hạn khi tay che nhau.
4. **Thành hình bằng cách nắm tay.** READY_LOCK → WIELDING khi tay cầm gươm nắm chặt (`isFist`, ổn định ~0,12 giây), hoặc theo điều kiện cũ (tay kia hạ xuống/biến mất rồi vung), hoặc tự động sau 1,5 giây ở READY_LOCK để không ai bị kẹt.
5. **Thu gươm có chủ đích.** Khi WIELDING, tay cầm gươm mở hẳn (`isOpen`) và gần đứng yên trong 1,0 giây → `DISMISSED`. Xuất `dismissProgress` 0..1; đặt lại về 0 ngay khi tay khép hoặc chuyển động nhanh. Không được kích hoạt nhầm trong lúc đang vung.
6. **Phát hiện nhát chém có hướng.** Theo dõi tốc độ mũi gươm; nhát chém bắt đầu khi vượt ngưỡng thấp, phát `SLASH_HEAVY` một lần khi vượt ngưỡng cao VÀ mũi gươm đã đi được quãng tối thiểu (lọc rung do nhiễu góc). Điền `frame.slash` (from, to, dir, power 1..2) đúng ở frame đó. Có thời gian hồi. Điền `swingNorm` (1 = đúng ngưỡng cao).
7. **Chiều dài gươm theo cỡ tay.** `length` ≈ 10 × `refScale`, kẹp trong [0,35; 0,85] × cạnh dài màn hình, là chiều dài hiển thị cuối cùng; `tipPos` khớp với nó. `handScale` giữ nguyên ý nghĩa (tỉ lệ cỡ chuôi/đầu sư tử).
8. **Làm mượt không phụ thuộc tốc độ khung hình** ở mọi trạng thái (thay các `lerp(..., 0.38)` cố định bằng alpha theo `dt`). Giữ bộ lọc thích nghi ở WIELDING.
9. **Không chạy nhận diện lặp trên cùng một khung video.** Nếu `video.currentTime` chưa đổi thì dùng lại kết quả trước.
10. `init(onProgress)` báo hai giai đoạn `'wasm'` rồi `'model'`. Nếu khởi tạo với GPU thất bại thì thử lại với CPU.
11. `handsVisible`, `gripClosed`, `refScale` luôn có giá trị hợp lệ (kể cả khi không thấy tay: `refScale` giữ giá trị cuối, mặc định 9% cạnh ngắn màn hình).

## B. Âm thanh (`soundEngine.ts`)

1. **Chuỗi đầu ra:** mọi nguồn → `masterGain` → `DynamicsCompressor` (chống vỡ tiếng) → loa. Thêm nhánh vang (`ConvolverNode` với xung tự sinh, đuôi ~1,8 giây, không gian lớn kiểu nhà chứa robot) cho các tiếng một-lần; tiếng nền chỉ gửi rất ít.
2. **Định vị:** tiếng ù và tiếng gió đi qua `StereoPannerNode`, theo `pan` của `updateContinuous`. `playHeavySlash` nhận `pan` riêng.
3. **Tiếng trầm nghe được trên loa nhỏ:** mọi cú "boom" phải có thêm lớp 80–200 Hz (hoặc méo tiếng nhẹ tạo hài bậc cao), không chỉ sine 28–38 Hz.
4. **Mỗi nhát chém khác nhau:** vị trí bắt đầu đọc bộ đệm nhiễu, cao độ, tần số lọc đều ngẫu nhiên trong biên độ nhỏ; `power` làm tiếng to, dài và trầm hơn.
5. **Chất kim loại và cơ khí:**
   - `playChargeStart`: tiếng khớp kim loại nặng (hai đầu sư tử chạm nhau) + tiếng dâng năng lượng.
   - `playChargeReady`: tiếng "đã đầy", ngắn, sáng.
   - `playChargeFizzle`: tiếng xì hụt, tụt cao độ.
   - `playDrawStart`: tiếng xé plasma khi bắt đầu kéo.
   - `playReadyLock`: giữ ý hiện tại, thêm tiếng khoá cơ khí.
   - `playSwordFormed`: thêm tiếng "keng" kim loại ngân dài (các thành phần không điều hoà, kiểu chuông/thép) trên nền nổ plasma + hợp âm anh hùng + trầm. Đây là âm thanh quan trọng nhất của app, phải dày và có đuôi vang.
   - `playDismiss`: gươm rút lại, năng lượng tắt dần.
6. **Tiếng nền theo `swingNorm`** (0..1,5) thay cho px/giây. Thêm hiệu ứng Doppler rõ hơn khi vung.
7. `suspend()` hạ ngay tiếng nền về 0 và tạm dừng `AudioContext`; `resume()` khôi phục.
8. `getRecordingStream()` trả về luồng từ một `MediaStreamAudioDestinationNode` nối sau compressor (tạo lười, trả `null` nếu chưa `init`).
9. Mọi nút tạo ra cho tiếng một-lần phải tự ngắt kết nối khi phát xong (không rò rỉ).

## C. Hình ảnh (`webglVfxEngine.ts`, `shaders.ts`)

### C1. Đưa video vào trong khung hình WebGL (nền tảng cho mọi thứ khác)

- Canvas trở thành lớp duy nhất, đục, không còn `mix-blend-mode`. Thẻ `<video>` bị ẩn (D lo CSS).
- Cảnh VFX vẫn render vào composer với nền trong suốt (alpha 0), qua bloom. Thêm **pass tổng hợp cuối** (ShaderPass tự viết) làm các việc sau, theo thứ tự:
  1. Lấy mẫu `VideoTexture` trực tiếp: lật gương ngang, khớp kiểu `object-fit: cover` (cùng phép tính với `gestureEngine.ts`). Màu video giữ nguyên, KHÔNG qua tone mapping.
  2. Làm tối + vignette theo `setCinematic`, tối thêm khi tụ năng lượng và trong lúc thành hình.
  3. **Ánh gươm hắt lên thế giới thật:** cộng màu chủ đề vào video theo khoảng cách tới đoạn thẳng chuôi→mũi (và tới tâm năng lượng khi tụ/kéo), cường độ theo trạng thái.
  4. Tone map (ACES xấp xỉ) + đổi sang sRGB cho lớp VFX, rồi trộn lên video: `video * (1 - alphaVfx) + vfx`.
  5. Rung màn hình bằng dịch UV (tác động cả video lẫn VFX, gươm không trượt khỏi tay), tách màu (chromatic aberration) theo xung lực, loé trắng.
- Nếu chưa có video (chế độ demo) thì nền là màu tối, mọi thứ khác vẫn chạy.
- Sửa độ phân giải composer theo `devicePixelRatio` (chặn 2). Bật khử răng cưa cho vật thể đặc (MSAA trên render target hoặc tương đương).

### C2. Sửa lỗi

- Tia lửa ở `triggerEvent` phải đổi sang toạ độ thế giới. Trọng lực kéo xuống.
- Hồ hạt: tổng tối đa ~700; phát liên tục tính theo hạt/giây × `dt` và bị chặn riêng (~150 hạt sống), để các đợt nổ luôn còn chỗ.
- Tia lửa và sét vẽ bằng dải/tứ giác có độ dày theo `refScale`, mờ dần theo tuổi; không dùng đường 1px.
- Dùng sóng xung kích (hiện là mã chết) ở READY_LOCKED, SWORD_FORMED, SLASH_HEAVY.
- Đèn điểm ở chuôi hiện vô dụng do suy giảm vật lý; sửa cho có tác dụng. Thêm môi trường phản chiếu (ví dụ `RoomEnvironment` + PMREM) để kim loại ra kim loại.
- Dòng plasma khi kéo dùng `theme.streamPlasma`.
- Mọi kích thước tuyệt đối (sao nổ, loé, độ dày dòng plasma…) co giãn theo `frame.refScale`.
- Không được văng lỗi khi `HandPoint` thiếu trường (kiểm tra an toàn).

### C3. Thanh gươm và đầu sư tử

- **Lưỡi gươm bản rộng kiểu Blazing Sword:** rộng ~9–11% chiều dài, lõi trắng nóng, mép màu chủ đề, sống gươm rõ, mũi nhọn. Không còn là que màu be.
- **Hào quang plasma luôn quay về camera** quanh trục lưỡi (không biến thành vạch khi xoay cổ tay).
- **Chắn tay nhìn thấy được**, nằm phía trước miệng sư tử khi bật sư tử.
- **Đầu sư tử nhận ra được là sư tử máy:** mõm thuôn, gờ mày, mắt vàng phát sáng, tai, bờm, hàm dưới có khớp, răng nanh. Đỏ cho tay cầm gươm, xanh lá cho tay kia. Hàm mở khi tụ/kéo, ngậm chuôi khi cầm gươm.
- **Che khuất ngón tay (khi tắt sư tử):** vẽ mặt nạ các đốt ngón của tay cầm gươm từ `rightHand.landmarks` vào một render target nhỏ; pass tổng hợp giảm alpha VFX theo mặt nạ để ngón tay thật ôm lấy chuôi. Khi bật sư tử thì không áp dụng.

### C4. Các chuỗi hoạt cảnh

- **Tụ năng lượng:** sao nổ lớn dần theo `chargeProgress`, hạt bị hút vào tâm; `CHARGE_READY` có một nhịp loé; `CHARGE_FIZZLE` tắt xì hơi.
- **Thành hình (0,9 giây sau `SWORD_FORMED`):** khựng hình ~80 ms → lưỡi mọc từ chuôi ra mũi (uniform che dần) màu trắng nóng → sóng xung kích + loé + rung mạnh + đợt tia lửa → nguội dần về màu chủ đề. Dùng `frame.stateTime` hoặc đồng hồ nội bộ.
- **Vệt chém:** lấy mẫu theo thời gian (sống ~0,22 giây, tới ~48 mẫu), nội suy cong mượt, mờ theo tuổi, chỉ hiện khi `swingNorm` đủ lớn; rộng và sáng hơn theo tốc độ.
- **Nhát chém mạnh (`SLASH_HEAVY`, dùng `frame.slash`):** khựng hình ~60 ms, vết chém phát sáng kéo dài qua màn hình theo `dir`, lưu ~0,6 giây rồi mờ, sóng xung kích tại mũi, xung tách màu, rung theo `power`.
- **Thu gươm (`DISMISSED`):** giữ tư thế cuối, lưỡi rút từ mũi về chuôi trong ~0,45 giây kèm tàn lửa, rồi mới ẩn. Khi `dismissProgress` > 0, lưỡi nhấp nháy mờ dần báo trước.

## D. Giao diện và ghép nối (`main.ts`, `index.html`, `style.css`)

1. **Ghép nối toàn bộ API mới** ở bảng trên: `setVideo`, `setCinematic` (thay `#dim-overlay`, xoá phần tử này), sự kiện mới → âm thanh mới, `updateContinuous(..., frame.swingNorm, pan)` với `pan` từ vị trí ngang của chuôi, `playHeavySlash(frame.slash.power, pan)`.
2. **CSS canvas:** bỏ `mix-blend-mode`; `<video>` vẫn phát nhưng không hiển thị (`opacity: 0`, không dùng `display: none`).
3. **Huấn luyện viên giữa màn hình, đọc được từ 2 m:**
   - Chữ chỉ dẫn lớn (`clamp()` theo khung nhìn, tối thiểu ~22px trên điện thoại), nằm ở 1/3 trên màn hình, không che tay.
   - Hình minh hoạ SVG nội tuyến cho từng bước: chụm hai tay → giữ → kéo ra → nắm tay → vung chém; mở tay để thu gươm.
   - Vòng tiến độ cho tụ năng lượng, thanh tiến độ cho kéo, vòng đếm cho thu gươm (`dismissProgress`).
   - Không thấy tay (`handsVisible === 0` quá 2 giây): "Lùi lại và giơ hai tay vào khung hình".
   - Khi đang cầm gươm, chỉ dẫn tự mờ đi sau vài giây để không che cảnh.
   - Nội dung chỉ dẫn đúng với hành vi thật ở mục A.
4. **Câu hô lớn kiểu tiêu đề** hiện 1,2 giây ở các mốc: `CHARGE_READY` → `theme.pilotCallout`, `READY_LOCKED` → câu ngắn "NẮM TAY ĐỂ RÚT GƯƠM!", `SWORD_FORMED` → `theme.formedCallout`. Có hiệu ứng vào/ra.
5. **Màn hình bắt đầu:** ba bước hướng dẫn có hình; tiến độ tải theo giai đoạn (âm thanh → camera → bộ nhận diện → mô hình); thông báo lỗi riêng cho từng trường hợp (bị từ chối quyền camera, không có camera, tải mô hình thất bại) kèm nút thử lại. Xin camera 1280×720 (ideal).
6. **Menu:** nút chạm tối thiểu 44px; nhãn tiếng Việt nhất quán; thêm "Tay cầm gươm: Phải/Trái" (`setSwordHand`), nút toàn màn hình, nút ghi hình.
7. **Ghi hình:** `canvas.captureStream(30)` + `soundEngine.getRecordingStream()` → `MediaRecorder` → tải file về. Có chỉ báo đang ghi. Ẩn nút nếu trình duyệt không hỗ trợ.
8. **Giữ màn hình sáng** (Wake Lock, xin lại khi tab hiện lại). **Tab ẩn:** `soundEngine.suspend()` + dừng vòng lặp; hiện lại thì chạy tiếp, đặt lại `lastTime`.
9. "Thu gươm" trong menu chỉ phát tiếng khi đang có gươm.
10. **Chế độ demo phục vụ kiểm thử (rất quan trọng với kiểm soát viên):**
    - Tay giả phải là `HandPoint` đầy đủ (đủ landmark, đủ trường 3D) qua một hàm dựng tay giả; frame giả đủ mọi trường mới.
    - `?demo=charging|drawing|ready|wielding` phải chạy không lỗi với sư tử bật.
    - `?demo=sequence`: tự chạy lặp cả chuỗi IDLE → CHARGING (0,9 s) → DRAWING (1,2 s) → READY_LOCK (0,8 s) → WIELDING (4 s, có 2–3 nhát chém phát `SLASH_HEAVY` với `slash` hợp lệ) → DISMISSED, phát đúng sự kiện ở từng mốc, gọi cả âm thanh nếu đã có thao tác người dùng.
    - `?demo=...&t=<giây>`: đóng băng chuỗi tại thời điểm đó (để chụp ảnh ổn định).
    - Chế độ demo cũng hiện huấn luyện viên và câu hô.
11. Tôn trọng `prefers-reduced-motion`: giảm hiệu ứng CSS (phần loé WebGL do C quản).

## Tiêu chí nghiệm thu (kiểm soát viên kiểm)

- `npx tsc --noEmit` và `npx vite build` sạch.
- Mọi chế độ demo chạy không có lỗi trên console; ảnh chụp từng mốc của `?demo=sequence` cho thấy đúng hoạt cảnh.
- Tia lửa nổ đúng tại tay; rung không làm gươm lệch khỏi tay; lưỡi gươm bản rộng, lõi trắng nóng; đầu sư tử nhận ra được.
- Chỉ dẫn đọc được ở khung nhìn 390×844.
- Rà mã: đúng chữ ký API, không sửa file ngoài phạm vi, không còn phụ thuộc tốc độ khung hình ở các mục đã nêu.
