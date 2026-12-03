# CCD 像素工廠

以 2D 像素風、自動運轉的「四層剖面工廠」，呈現一位工程師與 AI 檢測機的日常。全程自動播放、沒有任何操作、畫面上只有標題一行。

- 純靜態、零依賴：用任何靜態伺服器開 `index.html` 即可（ES modules 需要 http）。
- 模式：預設、`?kiosk`（全螢幕循環）、`?static&t=秒`（固定在指定時間的決定性單幀）；`prefers-reduced-motion` 改顯示靜態故事分格。
- 驗證：`npm run verify`（需要本機 Chrome 或 Edge，可用 `CHROME_PATH` 指定）。
- 方向、規格與交接：見 `docs/`。

## AI 生成素材揭露

D4 模式的金屬環、檢測照片與機櫃正面由 ChatGPT 圖片生成（透過 Codex CLI），提示詞收錄於 `art/prompts/`。畫面使用去背、縮小並量化的索引素材，物件移動、螢幕換圖與 LED 明滅由程式控制。
- `src/art/bg-plate.js`（背景索引資料）、`src/palette-d4.js`（主視覺調色盤）、`src/art/bg-light.js`（照明遮罩）都由 AI 生成的背景圖轉換而來。
  - 背景圖用 OpenAI 的圖片生成功能產生，經 Codex CLI 呼叫。
  - 轉換時縮放到 960×540、量化到固定調色盤，並移除中繼資料。
  - 原圖不進 repo；出處雜湊與處理參數記錄在 `art/manifest.json`。
- 這些素材目前只在開發用預覽頁 `tools/art/preview.html` 使用，正式網頁尚未採用（見 `docs/adr/0003-d4-fixed-background.md`）。
- 五張人物圖集由 AI 生成，經取樣、描邊、樓層調色與量化後輸出為 `src/art/actors.js`。人物提示詞與來源雜湊登記在 `art/actors-manifest.json`。
- 授權：程式碼與 AI 素材分開看待。純 AI 生成的圖像在部分法域可能不受著作權保護。
