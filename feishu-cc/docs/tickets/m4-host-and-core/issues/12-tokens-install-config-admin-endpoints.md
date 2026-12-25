# 12: 两种令牌和“安装配置”在桥接程序一侧放在哪里、谁生成，管理端点有哪些

Type: grilling
Blocked by: None
Status: resolved

## Question

1. **mod 令牌**：`install` 生成后写进每个配置目录的 mod 副本（`hooks/install-config.ts`）；桥接程序校验时从哪里读到它：配置文件、状态库、钥匙串，还是一个单独的文件。几个配置目录共用一个令牌还是各一个。M4 还没有 `install`（M7 才写），M4 的测试和手动运行时令牌从哪里来。
2. **安装配置**：协议规则 1、18 说桥接程序要读“装过 mod 的配置目录”，它们“是 install 写下的安装配置，不进状态库”。这份安装配置在桥接程序一侧是什么文件、放在哪里、和 `claude.config_dirs` 是什么关系。
3. **管理令牌**：“存在 run 目录里，只有本用户可读”：谁在什么时候生成（每次桥接程序启动，还是 `install`），文件名，`feishu-cc status` 怎么找到它。
4. **管理端点清单**：M4 要有哪些（至少 `status`），M5 的 `pair` 等以后加的怎么挂；管理端点和会话端点共用一个 socket 时，令牌校验怎么分（协议规则 12 写“Every endpoint answers 401 to a token that is not this installation's”）。

## 为什么还没定

- `docs/spec.md` §7.2 “鉴权”：“每个请求带安装时生成的令牌……用来拒绝旧安装留下的 mod（规则 12）。管理端点用另一个令牌，存在 run 目录里，只有本用户可读”。§3.5 `install`：“生成 mod 的安装配置模块 `hooks/install-config.ts`（权限 0600），写入 socket 路径、本次安装的令牌和这个配置目录”。没有写桥接程序自己从哪里读这个令牌。
- `docs/spec.md` §3.3 的路径表里没有令牌文件、安装配置文件、管理令牌文件。`packages/mod/src/install.ts` 的 `InstallConfig` 只有 mod 一侧的 `socketPath`、`token`、`configDir`。
- `packages/mod/src/protocol.ts` 规则 18：“The config dirs the bridge installed the mod into (1) are not in the store: they are the install configuration, written by the install step, so they are still there after a restart and after the store is lost”。`docs/spec.md` §7.2 “在场”：“安装时装过 mod 的（写在安装配置里，不进状态库，状态库丢了也还在）”。
- `docs/spec.md` §7.2 端点表：“`POST /admin/…` | 管理端点，给 `feishu-cc` 命令用：`status`、`pair` 等。不属于协议，由宿主层定”。§3.5：“`status`、`pair` 经本机接口的管理端点和桥接程序通信”。清单和请求、回答的形状都没定。
- `docs/plan.md` M4 第 4 条：“两种令牌”；退出标准：“`feishu-cc status` 能经管理端点拿到状态”。M7 第 5 条才写 `install`。
- `docs/research/dreamux-next.md` §5.2 第 11 条：同一系统用户下，本机 socket 的权限挡不住能跑 shell 的 agent，“要假设任何会话里的 agent 都能连上桥接进程、冒充 mod”。

## 已知的选项

- **令牌和安装配置写进一个桥接程序专用的文件**：例如 run 目录或状态目录下的一个 JSON（0600），`install` 写、桥接程序读；M4 提供一个开发用的生成方式。和“状态库丢了也还在”一致；代价是 §3.3 多一项路径。
- **写进 `config.yaml`**：配置是“唯一来源”（§16.1），但令牌是密钥一类的东西，§16.3 要求密钥不写进文件（那里说的是应用密钥）。
- **放钥匙串**：和应用密钥放在一起（§16.3）。代价是桥接程序每次启动都读钥匙串，launchd 环境下要实测能否读到。
- **每个配置目录一个令牌**：卸载一个目录时能单独作废；代价是桥接程序要知道令牌和目录的对应。共用一个：简单，`install` 重装就全部换新。
- **管理令牌**：桥接程序每次启动生成并写进 run 目录，`feishu-cc` 命令读文件；或 `install` 生成一次。前者重启即作废旧令牌；后者桥接程序没起来时也能预先校验。
- **校验分开**：`/admin/` 前缀只认管理令牌，其余只认 mod 令牌；或两个令牌都能访问全部端点。

## Answer

定（2026-12-09，主会话）。去处：`docs/spec.md` §3.3（路径表加两项）、§7.2 “鉴权”、§3.5。

1. **安装配置在桥接程序一侧是一个文件**：`~/.config/feishu-cc/install.json`，权限 0600，内容是本次安装的 mod 令牌和装过 mod 的配置目录清单。`install`（M7）写它，桥接程序启动时读、文件变了重读。放配置目录而不放状态目录：清空状态目录是重置状态库的自然做法，不该连带让每个终端的 mod 被 401 拒掉。不写进 `config.yaml`：令牌是密钥一类，而且那个文件是给人改的。不放钥匙串：桥接程序每次启动都要读，多一处 launchd 环境下的不确定。
2. **各配置目录共用一个令牌**。协议规则 12 说的是“这次安装的令牌”；重装即全部换新。按目录分令牌换来的只是单独卸载一个目录时能单独作废，不值得多一张对应表。
3. **`install.json` 和 `claude.config_dirs` 的关系**：`config.yaml` 里的是用户的意图（往哪些目录装、新开会话用哪个），`install.json` 里的是事实（实际装过哪些）。协议规则 1、18 要读的是后者。两者不一致由 `doctor`（M7）指出。
4. **管理令牌每次启动生成**，写进 `~/.local/state/feishu-cc/run/admin.token`（0600），退出时删。`feishu-cc status` 读这个文件再连 socket；文件不在或连不上，就报“桥接程序没在运行”。
5. **校验按路径前缀分开**：`/admin/` 下只认管理令牌，其余端点只认 mod 令牌，认不上都回 401。`install.json` 不在时（M7 之前，或还没安装）没有 mod 令牌，非管理端点一律 401；管理端点照常。M4 的测试把两种令牌直接传给启动桥接程序的入口，不经文件（2026-12-09 评审后改）。
6. **M4 的管理端点只有 `POST /admin/status`**。管理端点是宿主代码，不经插件；M5 的 `pair` 照样加（见“会话端点怎么挂到宿主的 socket 服务器上”那张票第 5 点）。
