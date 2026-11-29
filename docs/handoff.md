# 交接文件（活文件，每次合併與每期完成都要更新）

## 現況
- 第一期（P1）程式碼完成，已通過 L2 對抗驗證的第一輪並修完阻擋項與必修項（見「已決定」）。在 `p1-engine` 分支。**刻意尚未推送、沒有遠端**：公開 repo 要等修正後再驗證通過，由使用者自己建立。
- git 歷史已重寫為乾淨的兩段（main：docs、README、.gitignore；p1-engine：其餘），舊 commit 已用 reflog expire＋gc 清除。
- `npm run verify` 共 17 條，全綠。

## 已完成里程碑與 PR
- main：初始 commit（README、spec、handoff、.gitignore）。
- `p1-engine`：資料層（33 件事件、numbers、schema）、引擎（固定步長、delta 夾住、`?static`／`?kiosk`／reduced-motion）、英雄場景、DOM 疊層與文字面板、verify、CI 工作流程。
- PR：尚無。

## 已決定
- 檢測優化紀錄 9 筆（L2 第 5 項結論）：7 筆是補圖重訓，2 筆是送料調整，**沒有調過門檻**。論點 2 維持「5 件誤判，4 件靠修補資料重訓，1 件根因在送料」。P3 不要把「檢測優化 9 筆」整組稱為模型優化。
- B1 示意牆改為 4×3＝12 格，標為 mock「示意」，不對應真實相機數。
- `records.optimize` 為 hollow／log；L1-3b 白名單：樓層代號、D 序號、px、色碼、標籤名。
- solid 一律以實心琥珀七段字繪製（資料櫃的類別數也是）。
- 疊層標籤字級＝11×倍率；倍率小於 2 或寬度小於 768 一律改走文字面板（所有寬度字級都在 14px 以上）。
- 掃描器不豁免任何檔案（含 spec），掃檔名與所有非二進位檔，先還原零寬字元、跳脫與全形再比對。

## 下一步
1. 讓新的 L2 重驗阻擋項與掃描器（歷史、spec、掃描繞過）。
2. 通過後，由**使用者自己**在主 checkout 執行（代理不得執行）：
   ```
   cd "<主 checkout 路徑>"
   git status
   gh repo create ccd-pixel-factory --public --source . --push
   git push -u origin p1-engine
   gh pr create --base main --head p1-engine --title "P1: data layer, engine, hero scene" --body "見 docs/handoff.md"
   ```
   注意：主 checkout 的工作檔案是舊內容（main 的 ref 是從 worktree 端更新的）。執行前先在主 checkout 用 `git checkout -- .` 讓工作檔案對齊新的 main。然後在 repo 設定中把 Pages 的來源設為 GitHub Actions，CI 綠燈後由設計師合併。
3. P2 敘事層（見 `docs/spec.md` 第 7 節）；期初先交英雄截圖與手機實機截圖給顧問。

## 角色
- 主 session（Opus）：設計師／總監，寫規格與簡報、派工、審查、決定推送與合併，自己不寫程式碼。
- 協調者（Sonnet）：依簡報實作，交工前自己跑一次 `npm run verify`。
- L1（Haiku）：每輪執行 `npm run verify`，對照門檻回報數字，不做判斷；失敗或不確定一律升級 L2。
- L2（Sonnet，每次換新人）：每期最後一輪與高風險變更做對抗驗證。
- 顧問（Fable）：方向與設計品質、里程碑審查。

## 待決問題
1. 本機名稱清單若有新的供應商全名或人名，補在該本機檔（不進 repo）。
2. 無法轉成 L1 規則的項目：四位數日期寫法（會與一般四位數衝突）、同音或拼音的名稱寫法、事件文字的語意層組合推論（只能人工審）、devicePixelRatio 非整數時的像素均勻度。
3. `?kiosk` 的加大字與循環屬 P4。

## 安全規則（照 spec 第 6 節）
- 不出現：人名、公司、客戶、供應商、料號、機台編號（任何寫法）、真實月／日日期（一律用 D 日）、IP、主機名、本機路徑、真實公差或閾值。
- 素材複本、`data.json`、日誌 PDF、照片原檔一律不進 repo。**原始日誌資料夾與素材資料夾（都在使用者電腦上）禁止存取。**
- repo 內只放通用規則與長字串雜湊（`scripts/sensitive.sha256`）；人名、公司、供應商、料號等專有名詞明文只存在使用者電腦上的家目錄隱藏資料夾（路徑由 `scripts/lib/scan.mjs` 組出），verify 的 `L1-4b` 讀它；檔案不存在（例如 CI）時標為 skipped，不算失敗。
- 不寫死數字（D 序號與座標除外）。
- 不新增 npm 依賴；如果需要，先問使用者。
- 代理不得執行 `git config`、不得改 `.git/config` 或 hooks；commit 用 `git -c user.name=… -c user.email=…`。
- 不得結束不是自己啟動的程式；測試瀏覽器用臨時 `--user-data-dir`，只關自己的 PID。

## 接手檢查清單
1. 讀本文件與 `docs/spec.md`。
2. `git worktree list`，確認在 worktree 工作，不寫主 checkout。
3. 在 worktree 跑 `npm run verify`，確認全綠。
4. 看 `gh pr list` 有無未合併的 PR（開 PR 後更新上方「PR」一行）。
