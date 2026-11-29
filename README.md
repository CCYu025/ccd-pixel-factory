# CCD 像素工廠

以 2D 像素風、自動運轉的「四層剖面工廠」，呈現一位工程師與 AI 檢測機的日常。全程自動播放、沒有任何操作、畫面上只有標題一行。

- 純靜態、零依賴：用任何靜態伺服器開 `index.html` 即可（ES modules 需要 http）。
- 模式：預設、`?kiosk`（全螢幕循環）、`?static&t=秒`（固定在指定時間的決定性單幀）；`prefers-reduced-motion` 改顯示靜態故事分格。
- 驗證：`npm run verify`（需要本機 Chrome 或 Edge，可用 `CHROME_PATH` 指定）。
- 方向、規格與交接：見 `docs/`。
