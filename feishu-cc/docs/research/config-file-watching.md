# 实测：macOS 上用 Node 监听 `config.yaml`

- 日期：2026-12-09
- 回答：`docs/tickets/m4-host-and-core/issues/15-measure-config-file-watching.md`（票 15）
- 环境：macOS 27.2（26B123），Apple Silicon；Node v26.13.0；vim 9.1（`/usr/bin/vim`，补丁 1-1752）；BSD sed（`/usr/bin/sed`）
- 标签：[实测] 本机跑过、给出次数；[推断] 由实测推出，没有直接验证

## 结论

1. **挂所在目录、按文件名 `config.yaml` 过滤，不挂文件本身；事件类型不看。** [实测] 监听文件本身时，凡是换了 inode 的写法（vim 默认保存、`sed -i ''`、`mv` 覆盖、先写临时文件再改名、删除后重建），监听在收到一两个事件后就静默失效：之后再改文件一个事件都收不到（每种写法 5/5），也没有 `error` 事件（全部试验）和 `close` 事件（这五种写法补测各 3 次，都没有）。监听所在目录时，所有写法下监听都一直有效（每种 5/5）；目录本身被删掉、重建、再写一次文件，也还收得到（5/5）。挂目录时原地改写（VS Code 式写、`>` 重定向、`cp` 覆盖）报的多半也是 `rename`，一次保存报 1 到 3 个名为 `config.yaml` 的事件，所以 eventType 分辨不出发生了什么，只按文件名过滤。
2. **处理方式：每个名为 `config.yaml` 的事件把一个 200 毫秒的计时器重置，计时器到点时读一次文件。** [实测] 挂目录时，同一次保存里名为 `config.yaml` 的事件，观察到的最大间隔是 50.9 毫秒（vim 默认保存，5 次里 3 次分两批到达，第二批在 vim 进程退出约 40 毫秒后才到）；其余写法都在 0.1 毫秒内。写者分两次写、中间停 50 毫秒（这个停顿是我定的参数）时，这样防抖 20 毫秒 30/30 先读到前半截，100 和 200 毫秒 30/30 只读到完整内容。[推断] 200 毫秒盖住观察到的约 51 毫秒批次间隔，留约 4 倍余量，人感觉不到；但写者停顿比防抖还长时仍会读到半截，靠第 3 条兜底。
3. **半截文件读得到，而且可能是合法 YAML；兜底靠“后面还有事件、再读一次”，并要求校验拒绝空文档和缺段的文档。** [实测] 截断后写的写法，一收到事件就读：挂文件时 VS Code 式写第一个事件读到空文件 4/5（挂目录时同一写法只来一个事件，读到完整内容 5/5）；子进程分两次写，挂文件和挂目录都是 30/30 先读到前半截。但每次试验里**最后一个**名为 `config.yaml` 的事件之后读到的都是完整内容（挂目录的所有写法 5/5，半截读测试两种挂法 30/30）。先写临时文件再改名，立刻读 0/30 半截。[推断] 空文件和在行边界截断的前半截都能被 YAML 解析成功（本机没装 `yaml` 包，没有实际解析），所以“解析失败再重试”认不出它们。这对实现是一条要求：空文档、缺了必填段的文档必须判校验失败、沿用上一份好配置（§16.1），不能用默认值补齐；否则半截内容会生效，直到下一个事件。
4. **自己写回的回声能用内容哈希认出来。** [实测] 先写临时文件再改名时，挂目录收到 2 个名为 `config.yaml` 的事件和 1 个临时文件名的事件，每次读到的都是刚写入的完整内容（5/5，哈希一致）。[推断] 不必单独记“我刚写过”：记“当前生效配置的内容哈希”，读到的哈希相同就忽略，同时挡掉回声和一次保存里的重复事件。临时文件名和 `config.yaml` 不同（实测用 `.config.yaml.tmp-<pid>-<n>`），按文件名过滤就滤掉了。
5. **挂监听前目录必须存在，挂上后立刻读一次。** [实测] 对不存在的路径 `fs.watch` 直接抛 `ENOENT`（目录和文件都是，5/5）。监听上一级目录（不递归）能看到 `feishu-cc` 被建出来，但看不到里面的文件；看到目录再挂目录监听，若文件是紧接着 `mkdir` 写的，第一次写漏掉（5/5），隔 200 毫秒再写收得到（5/5）。[推断] 最简单的做法：桥接程序启动时自己 `mkdir -p ~/.config/feishu-cc`，再挂目录监听，挂上后读一次。目录被删再建后监听仍有效，只测了“删、建、写一次”；目录被改名移走、重建后多次写都没测，这两种情况下要不要重挂还不知道。

## 方法

- 实验脚本和原始结果都在临时目录 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/`，重启或例行清理可能把它清掉；没有放进仓库。
  - `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/harness.mjs`：写法矩阵（第 1 到 5 项和第 7 项）。每种写法 × 挂法（文件、目录、轮询）跑 5 次，每次用全新的子目录 `runs/<写法>-<挂法>-<n>/`。流程：建 `config.yaml`，等 300 毫秒，挂监听，等 300 毫秒，异步执行写法并从开始计时，收 1.5 秒事件；然后原地写一次（`fs.writeFileSync`）作“探针”，再收 1 秒，看监听还活着没有。每个事件回调里立刻 `readFile`，把内容分成 `final`（本次写入的内容）、`old`（写之前的内容）、`empty`、`ENOENT`、其他。
  - `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/partial.mjs` 和 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/writer.mjs`：半截读（第 6 项）。子进程把约 20 KB 的 YAML 分两次 `write` 写进去，第一次写前一半（刻意切在行中间），停 50 毫秒（这个停顿是我定的参数），再写后一半；对照组把同样的两次写写进同目录临时文件再 `rename`。监听方每个事件立刻读，同时跑 20、100、200 毫秒三个尾部防抖各读一次。每组 30 次。
  - `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/missingdir.mjs`：目录不存在、之后才创建、被删后重建（第 5 项后半），每种 5 次。
  - `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/summarize.mjs`、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/summarize-partial.mjs`：汇总。
  - 原始结果：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/results.jsonl`（`fs.watch` 矩阵）、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/results-poll.jsonl`（`fs.watchFile`）、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/results-missing.jsonl`、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/results-partial.jsonl`；`close` 事件补测（`harness.mjs` 加了 `close` 监听后，只跑挂文件、换 inode 的五种写法各 3 次）在 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-watch/results-closecheck.jsonl`。
- 全部在 `nice -n 15` 下顺序运行，没有并发跑两组实验。
- 时间都从“开始执行写法”起算；“写法耗时”包括起子进程（vim、sed、sh、cp、mv）的时间。

### 各写法用的命令

| 写法 | 实际执行 | 是否换 inode（实测，5/5） |
|---|---|---|
| vim 默认 | `vim --clean -es -c 'set backupskip=' -c '%s/^counter: .*/counter: N/' -c wq config.yaml` | 换 |
| vim `backupcopy=yes` | 同上，加 `set backupcopy=yes` | 不换 |
| VS Code（**模拟**） | Node 里 `fsp.open(path, 'w')`、`write`、`close`：截断后原地写同一个 inode | 不换 |
| `sed -i ''` | `sed -i '' 's/^counter: .*/counter: N/' config.yaml` | 换 |
| `>` 重定向 | `/bin/sh -c 'printf %s "$1" > "$2"'` | 不换 |
| `cp` 覆盖 | 先写 `other.yaml`，等 300 毫秒，`cp other.yaml config.yaml` | 不换 |
| `mv` 覆盖 | 先写 `other.yaml`，等 300 毫秒，`mv other.yaml config.yaml` | 换 |
| 临时文件再改名 | `fsp.writeFile('.config.yaml.tmp-<pid>-<n>')`，`fsp.rename` 到 `config.yaml` | 换 |
| 删除后重建 | `unlink`，等 100 毫秒，`writeFile` | 换 |

**vim 的“默认设置”怎么定的**：
- 不用 `vim -u NONE`：它进入 vi 兼容模式，`backupcopy` 变成 `yes`（原地写），不代表平时的 vim。不带 `-u` 的 `vim -es` 也一样（静默 Ex 模式不读 vimrc，`compatible`）。
- 平时交互打开的 vim 读 `/usr/share/vim/vimrc`，里面 `set nocompatible`；用 `vim -u /usr/share/vim/vimrc -es -c 'set bkc? wb? cp?'` 查到 `backupcopy=auto writebackup nocompatible`，和 `vim --clean` 的这几项相同，所以用 `--clean` 代表默认。本机没有 `~/.vimrc`。
- 清空 `backupskip`：macOS 上它默认含 `/private/tmp/*`，而实验目录在 `/private/tmp` 下，不清的话 vim 会跳过备份、原地写，和在 `~/.config` 下的表现不同。`~/.config` 不在 `backupskip` 里。
- 每次 vim 的事件末尾那个 `.config.yaml.swp` 事件是 `wq` 退出时删交换文件，不是保存本身。

## 结果

### `fs.watch` 监听文件本身（每种 5 次）

| 写法 | 收到的事件（eventType:filename） | 首个事件时刻 | 写完后监听还有效 | 立刻读到的内容 |
|---|---|---|---|---|
| vim 默认 | `rename:config.yaml~` ×2（5/5） | 17–190 毫秒 | **否**（0/5） | 第 1 个事件 `ENOENT` 4/5，第 2 个 `final` |
| vim `backupcopy=yes` | `change:config.yaml` ×2（5/5），间隔 ≤5 毫秒 | 19–36 毫秒 | 是（5/5） | 全 `final` |
| VS Code（模拟） | `change:config.yaml` ×2（5/5） | 0.2–0.4 毫秒 | 是（5/5） | 第 1 个 `empty` 4/5，第 2 个 `final` |
| `sed -i ''` | `rename:config.yaml` ×1（5/5） | 4–140 毫秒 | **否**（0/5） | `final` |
| `>` 重定向 | `change:config.yaml` ×1–3（次数不稳定：1、3、2、3、3） | 6–52 毫秒 | 是（5/5） | `final` |
| `cp` 覆盖 | `change:config.yaml` ×5–7，0.5 毫秒内 | 写法开始后 305–334 毫秒（含 300 毫秒准备） | 是（5/5） | `final` |
| `mv` 覆盖 | `rename:config.yaml` ×1（5/5） | 305–376 毫秒（含准备） | **否**（0/5） | `final` |
| 临时文件再改名 | `rename:config.yaml` ×1（5/5） | 0.5–0.7 毫秒 | **否**（0/5） | `final` |
| 删除后重建 | `rename:config.yaml` ×1（5/5），重建那次写没有事件 | 0.2–0.6 毫秒 | **否**（0/5） | `ENOENT` |

- vim 默认保存时，挂在文件上的监听报出的文件名是 `config.yaml~`：原 inode 被改名成备份文件，监听跟着这个 inode 走，备份删掉后就再无事件。[实测]
- 失效的监听没有触发 `error` 事件（所有试验都没有），也没有触发 `close` 事件（补测，换 inode 的五种写法各 3 次）。[实测]

### `fs.watch` 监听所在目录（每种 5 次）

“config.yaml 事件”指文件名恰为 `config.yaml` 的事件，即按文件名过滤后桥接程序会处理的那些。

| 写法 | 全部事件 | config.yaml 事件数 | config.yaml 事件间最大间隔 | 最后一个 config.yaml 事件距写法结束 | 最后一个事件时读到 | 监听还有效 |
|---|---|---|---|---|---|---|
| vim 默认 | 8–10 个：`.swx`、`.swp`、`4913`、`config.yaml`、`config.yaml~`… 全是 `rename` | 2–3 | **50.9 毫秒** | 42–46 毫秒 | `final` 5/5 | 是 5/5 |
| vim `backupcopy=yes` | 5–7 个，全是 `rename` | 1 | — | 42–46 毫秒 | `final` 5/5 | 是 5/5 |
| VS Code（模拟） | `rename:config.yaml` ×1 | 1 | — | 2–11 毫秒 | `final` 5/5 | 是 5/5 |
| `sed -i ''` | `rename:.!<pid>!config.yaml`、`rename:config.yaml` ×2 | 2 | 0.1 毫秒 | 6–11 毫秒 | `final` 5/5 | 是 5/5 |
| `>` 重定向 | `rename:config.yaml` ×1 | 1 | — | 9–11 毫秒 | `final` 5/5 | 是 5/5 |
| `cp` 覆盖 | `rename:config.yaml` ×1（另有准备阶段 `other.yaml` 一个） | 1 | — | 2–11 毫秒 | `final` 5/5 | 是 5/5 |
| `mv` 覆盖 | `rename:config.yaml` ×2（另有 `other.yaml` 两个） | 2 | 0 | 0–11 毫秒 | `final` 5/5 | 是 5/5 |
| 临时文件再改名 | `rename:.config.yaml.tmp-*`、`rename:config.yaml` ×2 | 2 | 0.1 毫秒 | 2–11 毫秒 | `final` 5/5 | 是 5/5 |
| 删除后重建 | `rename:config.yaml` ×2 | 2 | 100–109 毫秒（就是脚本里删和建之间的 100 毫秒停顿） | 10–11 毫秒 | 第 1 个 `ENOENT`，第 2 个 `final`，5/5 | 是 5/5 |

- 挂目录时，原地写也大多报 `rename`；探针（原地 `writeFileSync`）有时报 `rename`、有时报 `change`。[实测] eventType 不能用来区分写法。
- 挂目录的事件比挂文件晚约 10 毫秒到达，同一批里的事件常常合并成一个。[实测]
- vim 默认保存时事件分两批，两批间隔约 50 毫秒，第二批在 vim 进程已经退出约 40 毫秒后才到（写法结束后 42–46 毫秒）。[实测] [推断] 这是 macOS 目录监听后端（FSEvents）按批投递造成的，不是 vim 还在写；没有读 libuv 源码核实批次时长。其他写法 10 毫秒内就结束，看不到第二批，可能是因为所有变化都落在第一批里。
- 写法里的“准备”文件（`other.yaml`）、vim 的交换文件和 `4913` 探测文件、sed 的 `.!<pid>!config.yaml` 都会在目录里产生事件，按文件名过滤即可排除。[实测]

### 半截读（每组 30 次，约 20 KB，写者两次 `write` 之间停 50 毫秒）

| 写者 | 挂法 | 每次事件数 | 立刻读：半截 / 完整 | 最后一个事件读到完整 | 20 毫秒防抖 | 100 毫秒防抖 | 200 毫秒防抖 |
|---|---|---|---|---|---|---|---|
| 原地分两次写 | 文件 | 2（约 40 毫秒、95 毫秒） | 30 次前半截 / 30 次完整 | 30/30 | 先读到前半截再读到完整（30/30） | 只读到完整 30/30 | 只读到完整 30/30 |
| 原地分两次写 | 目录 | 2（约 50 毫秒、105 毫秒） | 30 / 30 | 30/30 | 同上 | 30/30 | 30/30 |
| 临时文件再改名 | 文件 | 1 | 0 / 30 | 30/30 | 30/30 | 30/30 | 30/30 |
| 临时文件再改名 | 目录 | 2（同一时刻） | 0 / 60 | 30/30 | 30/30 | 30/30 | 30/30 |

- 读到的半截都是新内容的前缀（`prefix`），没有读到新旧混合的内容。分两次写时第一次事件里的截断（`open` 的 `w` 标志）和第一次 `write` 合并成了一个事件，所以这组没读到空文件；VS Code 式写（同进程内截断后马上写）则在第一个事件读到空文件 4/5。[实测]
- 第一个事件约 40–50 毫秒才到，是因为写者是新起的 Node 子进程，启动要时间。[实测]

### 目录不存在、之后才创建、被删后重建（每种 5 次）

| 情况 | 结果 |
|---|---|
| `fs.watch` 一个不存在的目录或文件 | 立刻抛 `ENOENT`（5/5） |
| 监听上一级目录（不递归），建 `feishu-cc/` 后马上写 `config.yaml`，500 毫秒后再写一次 | 只收到 `rename:feishu-cc`，里面文件的两次写都收不到（5/5） |
| 监听上一级目录（`recursive: true`），同上 | 收到 `rename:feishu-cc`、`rename:feishu-cc/config.yaml`，500 毫秒后那次写也收到（5/5） |
| 上一级监听看到 `feishu-cc` 后再挂目录监听；文件在 `mkdir` 之后紧接着写 | 挂上了，但**第一次写漏掉**（5/5）；之后的写收得到 |
| 同上，`mkdir` 后隔 200 毫秒再写 | 第一次写收得到（5/5） |
| 挂在 `feishu-cc/` 上，`rm -rf` 掉它，300 毫秒后重建目录并写 `config.yaml` | 删时收到 `change:feishu-cc`；重建并写文件后又收到 `change:feishu-cc`、`rename:config.yaml`，监听没失效（5/5） |

- 在刚建好的目录上挂监听，前 300 毫秒内可能收到一个文件名是被监听目录自己名字的 `change` 事件（上表第 2、3 行每次都有）；目录建好 600 毫秒后再挂的主矩阵里，挂上后的“写前”事件是 0（90 次全 0）。[实测] [推断] 是目录刚建出来的那次变化被补发；按文件名过滤会把它滤掉。

### 可选对照：`fs.watchFile` 轮询，间隔 100 毫秒（每种 5 次）

| 写法 | 回调次数 | 首次回调时刻 | 写完后还有效 | 读到 |
|---|---|---|---|---|
| vim 默认 | 1 | 101–606 毫秒（写法本身 37–544 毫秒） | 是 | `final` |
| vim `backupcopy=yes` | 1 | 103–205 毫秒 | 是 | `final` |
| VS Code（模拟） | 1 | 1–102 毫秒 | 是 | `final` |
| `sed -i ''` | 1 | 101–105 毫秒 | 是 | `final` |
| `>` 重定向 | 1 | 101–205 毫秒 | 是 | `final` |
| `cp` 覆盖 / `mv` 覆盖 | 1 | 402–407 毫秒（含 300 毫秒准备） | 是 | `final` |
| 临时文件再改名 | 1 | 101–102 毫秒 | 是 | `final` |
| 删除后重建 | 2（先报文件不存在，再报重建） | 1–102 毫秒、102–203 毫秒 | 是 | `ENOENT`，然后 `final` |

- 轮询按路径 `stat`，换 inode 不失效，每次写法只回调一次，延迟约一个间隔。[实测] 代价是常驻每 100 毫秒一次 `stat`；Node 默认间隔 5007 毫秒没有测，按定义延迟会到 5 秒左右 [推断]。轮询同样会在写到一半时读到半截（取决于 `stat` 落在哪一刻），这组样本里没碰上，不能据此说它不会 [推断]。

## 没测到或只是模拟的

- **VS Code 是模拟的**：本机装了 `code`，但没有起真的 VS Code 去保存（那要驱动一个图形界面程序）。按它已知的保存方式模拟成“截断后原地写同一个 inode”。VS Code 若开了别的保存方式（例如原子保存）结果会不同，没测。
- **nvim**：本机没有安装，没测。
- **真实的 `~/.config`**：按要求没碰，实验都在 `/private/tmp` 下；vim 的 `backupskip` 差异已按上文处理。别的差异（例如 `~/.config` 是符号链接，或 `config.yaml` 本身是 dotfiles 工具建的符号链接）没测。[推断] vim 遇到符号链接或多重硬链接会改成原地写，监听目录时这类情况可能要监听链接目标所在的目录。
- **YAML 解析**：仓库和实验目录都没装 `yaml` 包，没有实际解析半截内容；“空文件、行边界截断的前缀也能解析成功”是推断。
- **`fs.watchFile` 默认 5007 毫秒间隔**：没测，只测了 100 毫秒。
- **目录被改名移走、目录重建后的多次写**：没测（见结论 5）。
- **批次时长的来源**：约 50 毫秒的批次间隔只是观察值，没有读 libuv 或 FSEvents 的源码确认。
- **样本量**：写法矩阵每格 5 次、半截读每组 30 次，都是在机器有人使用、实验降了优先级的情况下跑的；更重的负载下事件延迟和批次间隔可能更长。
