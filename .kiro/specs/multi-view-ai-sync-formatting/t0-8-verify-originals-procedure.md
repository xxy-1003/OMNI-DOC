# T0.8: read-only check of the original documents (you run this)

Purpose: prove that `server/data/documents` has an offline copy, and that neither the originals nor the copy changed since then. The agent never runs any of this against `server/data`.

## Rules

- **Do not run the app, the server (port 3001), the sandbox against that folder, or an editor that saves into it while you copy or hash.** Before you start, confirm nothing listens on 3001:
  ```powershell
  Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue
  ```
  No output means the port is free.
- Every command below only reads the originals (`robocopy` without `/MOVE`, `/MIR` or `/PURGE`, `Get-ChildItem`, `Get-FileHash`). Never add `-Recurse -Force` to a `Remove-Item`, never use `Move-Item`, never restore into `server/data`.
- Keep the backup folder and the hash lists **outside the repository** and outside `server/data`. A folder that a cloud client (for example OneDrive) syncs is acceptable for the backup, but not for the copy you hash in Step 3 while it is syncing; pick a local folder such as `C:\OmniBackups`.
- The recovery backup `0fc38654-recovery-backup.txt` is untracked (git ignores only `server/data/documents/*.json`). It is included in the copy and in every list. You do not open or edit it. Hashing it reads its bytes inside PowerShell and prints only the hash.

Set these variables once in the PowerShell window you use for all steps (change the dates and paths if you like):

```powershell
$repo     = "C:\SelfdoneAPP\Omni-doc\OMNI-DOC"
$src      = Join-Path $repo "server\data\documents"
$stamp    = Get-Date -Format "yyyyMMdd-HHmmss"
$root     = "C:\OmniBackups\omni-originals"          # outside the repo
$backup   = Join-Path $root "documents-$stamp"       # the offline copy
$lists    = Join-Path $root "lists"                  # hash lists
New-Item -ItemType Directory -Force -Path $root, $lists | Out-Null
```

## Step 1 (you): copy offline

`robocopy` reads the source and writes only to the destination. Exit codes 0 to 7 mean success (1 means files were copied); 8 or more means a failure.

```powershell
robocopy $src $backup /E /COPY:DAT /DCOPY:DAT /R:0 /W:0 /NP /LOG:"$lists\robocopy-$stamp.log"
"robocopy exit code: $LASTEXITCODE"
```

- Do **not** add `/MIR`, `/PURGE`, `/MOV` or `/MOVE`: they delete or move source files.
- If you prefer PowerShell only (also read-only for the source):
  ```powershell
  Copy-Item -LiteralPath $src -Destination $backup -Recurse -ErrorAction Stop
  ```
  Do not use `Copy-Item` into an existing destination folder (it would nest a second copy); `$backup` must not exist yet.
- Do not move, rename or delete anything in `server/data`.

## Step 2: hash every file in both places

The list is written outside `server/data`, sorted by name, one entry per file (relative path with `/`, SHA-256, size). It includes the recovery backup `.txt` and any other file or subfolder.

```powershell
function Get-HashList([string]$dir) {
  $full = (Resolve-Path -LiteralPath $dir).Path.TrimEnd('\')
  Get-ChildItem -LiteralPath $full -Recurse -File -Force |
    Sort-Object { $_.FullName.Substring($full.Length + 1) } |
    ForEach-Object {
      [pscustomobject]@{
        Name   = $_.FullName.Substring($full.Length + 1).Replace('\', '/')
        Sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLower()
        Length = $_.Length
      }
    }
}

$origList   = @(Get-HashList $src)
$backupList = @(Get-HashList $backup)

# Keep the baseline as JSON (the optional helper script reads this format) and as a plain list.
$baselineJson = Join-Path $lists "baseline-originals-$stamp.json"
ConvertTo-Json -InputObject $origList -Depth 3 | Set-Content -LiteralPath $baselineJson -Encoding UTF8
$origList   | Export-Csv -LiteralPath (Join-Path $lists "originals-$stamp.csv") -NoTypeInformation -Encoding UTF8
$backupList | Export-Csv -LiteralPath (Join-Path $lists "backup-$stamp.csv")    -NoTypeInformation -Encoding UTF8

"originals: $($origList.Count) files   backup: $($backupList.Count) files"
```

**Keep `baseline-originals-<stamp>.json` and do not overwrite it.** It is the reference for Step 5. If a baseline from before Cycle D exists, use that one in Step 5; a baseline taken today proves only "unchanged since today".

## Step 3: compare originals and backup

```powershell
# Name + hash comparison. No output from Compare-Object means identical.
$diff = Compare-Object -ReferenceObject $origList -DifferenceObject $backupList -Property Name, Sha256
if ($diff) { $diff | Sort-Object Name | Format-Table Name, Sha256, SideIndicator -AutoSize } else { "Name and hash: identical" }

# Counts, total size and per-file size.
$origBytes   = ($origList   | Measure-Object Length -Sum).Sum
$backupBytes = ($backupList | Measure-Object Length -Sum).Sum
"files:  originals=$($origList.Count)  backup=$($backupList.Count)"
"bytes:  originals=$origBytes  backup=$backupBytes"
$sizeDiff = Compare-Object -ReferenceObject $origList -DifferenceObject $backupList -Property Name, Length
if ($sizeDiff) { $sizeDiff | Sort-Object Name | Format-Table Name, Length, SideIndicator -AutoSize } else { "Sizes: identical" }

# Match and mismatch counts.
$byName = @{}; foreach ($b in $backupList) { $byName[$b.Name] = $b }
$match = 0; $mismatch = 0; $missingInBackup = 0
foreach ($o in $origList) {
  if (-not $byName.ContainsKey($o.Name)) { $missingInBackup++ }
  elseif ($byName[$o.Name].Sha256 -eq $o.Sha256 -and $byName[$o.Name].Length -eq $o.Length) { $match++ }
  else { $mismatch++ }
}
$extraInBackup = ($backupList | Where-Object { -not ($origList.Name -contains $_.Name) }).Count
"match=$match  mismatch=$mismatch  missingInBackup=$missingInBackup  extraInBackup=$extraInBackup"
```

Expected: `mismatch=0 missingInBackup=0 extraInBackup=0`, equal file counts and equal byte totals. T0.8 is satisfied when this holds and you have stored `baseline-originals-<stamp>.json` and the backup folder.

## Step 4: the recovery backup file

`0fc38654-recovery-backup.txt` sits in `server/data/documents` and is untracked.

- It is **included** in `$src`, in the copy and in both lists, like any other file. Nothing in the steps above opens it in an editor, prints it or changes it.
- Check that it is in the lists:
  ```powershell
  $origList | Where-Object Name -like '0fc38654-recovery-backup*' | Format-Table Name, Sha256, Length -AutoSize
  $backupList | Where-Object Name -like '0fc38654-recovery-backup*' | Format-Table Name, Sha256, Length -AutoSize
  ```
- Do not "tidy" it, add it to git, or move it. Git does not hold it, so the offline copy is its only second copy.

## Step 5: repeat after Cycle D (prove the originals did not change)

Run this when nothing is using the folder (same rules as above). It compares **today's originals** and **today's backup** with the **stored baseline**. Both must match.

```powershell
$baseline = @(Get-Content -LiteralPath $baselineJson -Raw | ConvertFrom-Json)   # the file from Step 2 (or an earlier one)
$nowOrig   = @(Get-HashList $src)
$nowBackup = @(Get-HashList $backup)

"originals vs baseline:"
$d1 = Compare-Object -ReferenceObject $baseline -DifferenceObject $nowOrig -Property Name, Sha256
if ($d1) { $d1 | Sort-Object Name | Format-Table Name, SideIndicator -AutoSize } else { "  identical ($($nowOrig.Count) files)" }

"backup vs baseline:"
$d2 = Compare-Object -ReferenceObject $baseline -DifferenceObject $nowBackup -Property Name, Sha256
if ($d2) { $d2 | Sort-Object Name | Format-Table Name, SideIndicator -AutoSize } else { "  identical ($($nowBackup.Count) files)" }
```

In `SideIndicator`, `<=` means "in the baseline only" (file missing or changed since), `=>` means "now only" (new or changed file).

### Optional helper: `scripts/verify-originals.mjs`

Read-only. It needs both arguments and has no default folder. It never writes anything, in the folder or elsewhere, and prints file names only on a mismatch. Exit code 0 means all match, 1 means a difference, 2 means a usage error.

```powershell
node "$repo\scripts\verify-originals.mjs" --dir $src    --baseline $baselineJson
node "$repo\scripts\verify-originals.mjs" --dir $backup --baseline $baselineJson
```

The agent has tested it only on temporary folders (`src/__tests__/verifyOriginals.test.ts`) and has never pointed it at `server/data`.

## If anything does not match

1. **Stop.** Do not start the app or the server.
2. **Do not restore, copy over, delete or "fix" anything automatically**, in either direction. Do not open the changed files.
3. Send me **only the file names** (the `Name` column, with the `SideIndicator`), and which comparison showed them (originals vs backup, originals vs baseline, or backup vs baseline). No file contents, and the hashes are not needed.
4. Keep `$lists` and `$backup` untouched until we have decided what to do.
