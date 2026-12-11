# Git Graph Extension — 待辦事項

## 本次任務:commit 檔案清單浮層功能(`feat/commit-files-overlay`)

### 已完成
- [x] 建立功能分支 `feat/commit-files-overlay`(從 main 40af74f)
- [x] 更新 `docs/design.md`:`/commit/files`、`/commit/diff-file`、`/status` API 定義
- [x] `service/main.ts`:新增 `/commit/files`(`parseNumstat`/`parseNameStatus`,`{ commitFiles: [...] }`)與 `/commit/diff-file`(`{ diff: string }`);merge 對第一父、root 對空樹;輸入皆經 SHA/路徑守衛
- [x] `status/view.ts`:新增 `.file-list-*`、`.file-diff-*`、`.patch-line`、`.file-list-trigger` CSS,`.card` 加 `position:relative`
- [x] `panel/main.ts`:浮層(showFilesOverlay/renderFileListOverlay/createFileRow)+ 單檔 diff(renderFileDiffOverlay/showFileDiff);模塊級狀態跨 poll 保存;折疊/換列/離列清除
- [x] `status/main.ts`:與 panel 完全同步的實作(hand-maintained copies 慣例)
- [x] `bun run build` 重建三個 bundles(status/main.js、panel/main.js、service/main.js)
- [x] `./scripts/lint.sh` 全數通過(typecheck + node --check ×3)
- [x] 更新 `docs/panel.md`、`docs/status.md`(功能缺口表標記 resolved)

### 後續(待定)
- [ ] 合併至 main(**等待使用者確認**)

## 背景備註

- 此功能先前曾於 `feat/git-graph-commit-files-diff` 分支開發(e685065/29bc89e/5789c09/eded3c4),後因分支重置遺失;本次於新分支以符合現行程式碼慣例的方式重寫(shape-guard schemas、命名對齊既有 style)。
- host SDK 無單檔 diff API,故採後端自取 unified diff、iframe 內浮層呈現。