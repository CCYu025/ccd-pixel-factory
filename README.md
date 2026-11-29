# CCD 像素工廠

以 2D 像素風、自動運轉的「四層剖面工廠」呈現自動檢驗設備的機器學習工作流程。

- 純靜態、零依賴：用任何靜態伺服器開 `index.html` 即可（ES modules 需要 http）。
- 模式：預設、`?kiosk`（全螢幕循環）、`?static`（決定性單幀）；`prefers-reduced-motion` 等同 static。
- 驗證：`npm run verify`（需要本機 Chrome 或 Edge，可用 `CHROME_PATH` 指定）。
- 規格與交接：見 `docs/`。
