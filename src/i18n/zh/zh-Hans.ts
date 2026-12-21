import dedent from "dedent";

export default {
    components: {
        "posts-selector": {
            "selection-buttons": {
                "select-all-pages": '全选所有页',
                "select-all": '全选',
                "clear-all-pages": '清空所有页',
                clear: '清空',
            },
            list: {
                search: '搜索'
            },
            buttons: {
                "open-post": '打开帖子页面',
                ok: '确认',
                cancel: '取消',
            },
            "image-loading": '加载中...',
        }
    },
    api: {
        name: 'Pawchive/Kemono API',
        settings: {
            "group-cache": '缓存',
            "api-cache-expires": {
                label: 'API缓存有效期',
                caption: '单位：分钟；过期的缓存将被自动清理',
            },
            "clear-api-cache": {
                label: '清理API缓存',
                caption: '确保从服务器获取最新数据',
                button: '清理',
                cleared: {
                    summary: 'API 缓存清理',
                    detail: '清理了 {count} 条缓存',
                },
            },
        },
    },
    settings: {
        name: '设置',
        menu: {
            label: '设置',
        },
        gui: {
            title: '设置',
            "tabpanel-placeholder": '选择一个模块以进入其设置',
            "no-items-placeholder": '设置列表为空',
            "reload-to-apply": '修改此设置后，已打开的页面需要刷新后才能生效',
            "help-header": '帮助 - {name}',
            "mobile-dialog": {
                ok: '保存',
                cancel: '取消',
            },
            "value-string": {
                switch: {
                    true: '已开启',
                    false: '已关闭',
                }
            }
        }
    },
    appearance: {
        settings: {
            label: '外观',
            group: '常规设置',
            language: {
                label: '界面语言',
                caption: '切换脚本界面的显示语言',
                options: {
                    auto: '跟随系统',
                    'zh-Hans': '简体中文',
                    'zh-Hant': '繁體中文',
                    en: 'English',
                },
            },
            "dark-mode": {
                label: '深色模式',
                caption: '切换脚本界面的深浅色显示',
                options: {
                    system: '跟随系统',
                    light: '浅色',
                    dark: '深色',
                },
            },
            "theme-color": {
                label: '主题色',
                caption: '切换脚本界面的主色调',
                options: {
                    default: 'Kemono橙',
                    blue: '蓝色',
                    green: '绿色',
                    purple: '紫色',
                    pawchive: 'Pawchive粉',
                    custom: '自定义',
                },
            },
            "custom-color": {
                label: '自定义主题色',
                caption: '在主题色选择“自定义”时生效',
            },
        },
    },
    misc: {
        settings: {
            label: '辅助功能',
            "download-guard": '下载守护',
            "confirm-close": {
                label: '关闭前确认',
                caption: '存在下载中或已暂停的任务时，关闭标签页前弹出确认提示',
            },
            "title-indicator": {
                label: '标题标识',
                caption: '下载中在标签页标题前加 [↓]，暂停中加 [⏸]',
            },
        },
    },
    downloader: {
        "show-ui": '下载管理器',
        name: '下载器',
        gui: {
            title: '下载器',
            "title-detail": '任务详情 - {name}',
            "title-detail-noname": '任务详情',
            back: '返回',
            "retry-all": '一键重试',
            "retry-all-running": '重试中 {retried}/{total}',
            "retry-all-done": '重试完成',
            "retry-all-detail": '成功 {succeeded}，仍失败 {failed}，跳过 {skipped}',
            "retry-all-cancel": '取消重试',
            "retry-all-cancelled": '已取消重试',
            "retry-all-empty": '没有失败任务',
            "failed-summary": '失败任务 {roots} 个 · 失败文件 {files} 个',
            tabs: {
                active: '进行中',
                init: '初始化',
                queue: '排队中',
                paused: '已暂停',
                ongoing: '下载中',
                complete: '已完成',
                aborted: '已取消',
                error: '存在错误',
                finalizing: '收尾中'
            },
            "task-component": {
                common: {
                    caption: '下载进度: {percentage}%, {finished} / {total}',
                    unknown: '未知',
                    init: '初始化',
                    queue: '排队中',
                    ongoing: '下载中',
                    paused: '已暂停',
                    complete: '已完成',
                    aborted: '已取消',
                    error: '存在错误',
                    finalizing: '收尾中',
                    "pack-archive": '打包 zip 保存当前成功的文件',
                    "repack-archive": '重新生成压缩包',
                    "title-nodata": '等待获取任务信息中',
                    "caption-nodata": 'service: {service}, creator id: {creatorId}, post id: {postId}',
                    pause: '暂停下载',
                    unpause: '取消暂停',
                    retry: '重试',
                    "retry-count": '重试 {used}/{max}',
                    "retry-infinite": '无限重试中',
                    "force-retry": '强制重试',
                    more: '更多',
                    copied: '已复制',
                    "error-with-status": '{label}（HTTP {status}）',
                    "error-expand": '任务信息获取失败：{reason}',
                    "error-summary-files": '成功 {succeeded} / 失败 {failed} / 共 {total} 个文件',
                    "error-summary-files-aborted": '成功 {succeeded} / 失败 {failed} / 已取消 {aborted} / 共 {total} 个文件',
                    "error-summary-resources": '{count} 个子任务展开失败',
                    "error-summary-resources-append": '，另有 {count} 个子任务展开失败',
                    "error-summary-with-reason": '{summary}（{reason}）',
                    "dropped-by-engine": '已跳过 {count} 项（当前下载器不支持）',
                    "engine-tooltip": '此任务使用的下载器',
                    "selection-tag": '仅{types}',
                    "list-separator": '、',
                    "rebind-unsupported-save": '{provider} 不支持直接下载文字内容，该文件无法用当前下载器重新下载',
                    "rebind-unsupported-download": '{provider} 不支持下载文件，该文件无法用当前下载器重新下载',
                    "error-reason-mixed": '{label} 等 {count} 类错误',
                    errors: {
                        network: '网络连接中断',
                        timeout: '请求超时',
                        http: '服务器返回异常',
                        "rate-limit": '请求过于频繁',
                        auth: '没有访问权限',
                        "not-found": '资源不存在',
                        fs: '本地文件读写失败',
                        quota: '存储空间不足',
                        permission: '文件访问权限被拒绝',
                        unsupported: '当前下载器不支持该操作',
                        aborted: '下载已取消',
                        unknown: '未知错误',
                    },
                    "confirm-delete-files": '同时删除已下载的文件',
                    "confirm-restart": {
                        label: '重新下载',
                        message: '确定要重新开始下载任务 <span class="text-primary">{name}</span> 吗？<br>现有下载进度将丢失，从头开始下载',
                        header: '确认重新下载',
                        accept: '重新下载',
                        reject: '算了',
                    },
                    "confirm-rebind": {
                        label: '用当前下载器重新下载',
                        message: '将改用当前下载器重新下载任务 <span class="text-primary">{name}</span> 吗？<br>该任务及其包含的所有文件都会使用新下载器从头下载，文件将保存至新下载器的目录；<br>不同下载器可下载的内容不同，下载的文件数量与编号可能发生变化',
                        header: '用当前下载器重新下载',
                        accept: '重新下载',
                        reject: '算了',
                    },
                    "confirm-abort": {
                        label: '停止（取消）下载',
                        message: '确定要停止（取消）下载任务 <span class="text-primary">{name}</span> 吗？<br>尚不支持断点续传，如需重新下载将会从头开始',
                        header: '确认停止（取消）下载',
                        accept: '停止',
                        reject: '算了',
                    },
                    "confirm-remove": {
                        label: '移除下载任务',
                        message: '确定要移除下载任务 <span class="text-primary">{name}</span> 吗？<br>将彻底移除下载任务，如需重新下载请重新在对应页面点击下载按钮',
                        header: '确认移除下载任务',
                        accept: '移除',
                        reject: '算了',
                    },
                    recovery: {
                        reject: '稍后',
                        done: '已重新选择下载目录，正在重试 {count} 个文件',
                        cancelled: '未更改下载目录',
                        failed: '重新选择下载目录失败',
                    }
                },
                save: {
                    caption: {
                        ongoing: '正在将保存文件...',
                        complete: '文件已保存',
                    },
                },
                file: {
                    caption: '下载进度: {percentage}%, {finished} / {total}',
                    copyLink: '复制下载链接',
                },
                post: {
                    caption: '共 {total} 个文件，已下载 {finished} 个',
                    "caption-aborted": '，已取消 {aborted} 个',
                },
                posts: {
                    caption: '共 {total} 个帖子，已下载 {finished} 个',
                    "caption-aborted": '，已取消 {aborted} 个',
                },
                resource: {
                    caption: '共 {total} 项，已下载 {finished} 项',
                    "caption-aborted": '，已取消 {aborted} 项',
                    "caption-finalizing": '正在处理 {finished} / {total}',
                },
                "resource-types": {
                    post: '帖子',
                    posts: '帖子合集',
                    creator: '创作者',
                    server: '服务器',
                    channel: '频道',
                },
            }
        },
        "download-options": {
            title: '选择内容下载',
            "types-label": '按文件类型筛选下载',
            "select-all": '全选',
            clear: '清空',
            "by-extension": '扩展名',
            "extension-count": '已选 {selected} / {total} 种',
            "selected-files": '已选 {selected} / {total} 个文件',
            "empty-selection": '未选择任何文件',
            "download-all": '下载全部 {total} 个文件',
            "download-selected": '下载 {count} 个文件',
            download: '下载',
            cancel: '取消',
            "no-extension": '（无扩展名）',
            "button-label": '自定义下载',
            categories: {
                image: '图片',
                video: '视频',
                audio: '音频',
                archive: '压缩包',
                text: '文字',
                other: '其他',
            },
        },
        settings: {
            label: '下载器',
            "feature-not-supported": '当前下载器（{provider}）不支持修改此设置',
            provider: {
                label: '下载器',
                caption: '默认使用浏览器内置下载器，其它下载器有各自优势但需自行测试兼容性；切换后仅影响新发起的下载，已开始的任务会继续用原下载器完成',
                options: {
                    browser: '浏览器内置下载器',
                    fsa: 'File System API',
                    aria2: 'Aria2 RPC',
                },
                // 注意：若修改了此处的templates，应该同时检查是否需要修改src\modules\downloader\gui\setting-help\Provider.vue
                help: {
                    instruction: '不同的下载器有着不同的特性，以下表格为对您的浏览器和脚本管理器测试得出的兼容性数据：',
                    table: {
                        corner: {
                            provider: '下载器',
                            support: '功能',
                        },
                        provider: {
                            browser: '浏览器内置下载器',
                            fsa: 'File System API',
                            aria2: 'Aria2 RPC',
                        },
                        support: {
                            self: '下载器自身可用性',
                            pause: '暂停/继续下载',
                            "abort-files": '取消任务时删除已下载文件',
                            dir: '保存文件时创建文件夹结构',
                        },
                    },
                    questionable: '开发者并不能100%确定此项的兼容性和可用性，请自行测试',
                    aria2NeedInstall: dedent`
                        需要自行安装并配置好aria2
                        同时推荐使用专业的aria2客户端GUI
                    `.replaceAll('\n', '<br>'),
                    fsaMobile: '移动端浏览器可能会出现文件读写问题，请自行测试',
                },
            },
            filename: {
                label: '文件命名',
                caption: '可以使用模板进行文件命名，清空即可恢复默认文件名',
                // 注意：若修改了此处的templates，应该同时检查是否需要修改src\modules\downloader\gui\setting-help\Filename.vue
                help: {
                    header: dedent`
                        您可以使用斜杠创建文件夹结构，windows使用"\"，苹果/linux/安卓使用"/"
                        如果发现使用了斜杠依然无法创建文件夹，请尝试修改设置使用其他下载器，比如FileSystemAPI或者Aria2
                        以下是推荐通用模板变量，可在自定义文件名中使用，不区分大小写，使用时需保留大括号（可直接点击复制）
各站点适配器会尽量提供这些变量；站点专属模板（各站点设置组中）优先级高于通用模板
                    `.replaceAll('\n', '<br>'),
                    markup: '模板',
                    desc: '说明',
                    templates: {
                        PostID: '帖子内容ID',
                        CreatorID: '作者ID',
                        Service: '平台（如"fanbox"/"fantia"等等）',
                        P: '该文件在当前文件夹层级是第几个文件；可用{syntax}等指定前导零位数',
                        Name: '服务器上的文件原名',
                        Base: '文件原名的非扩展名部分（如"abc.jpg"中的"abc"）',
                        Ext: '文件原名的扩展名部分（如"abc.jpg"中的"jpg"）',
                        Title: '帖子内容标题',
                        Creator: '创作者名',
                        Year: '四位数年份',
                        Month: '两位数月份',
                        Date: '两位数日期',
                        Hour: '两位数时间',
                        Minute: '两位数分钟',
                        Second: '两位数秒',
                        Timestamp: '纯数字时间戳',
                        Timetext: '文本时间戳',
                    },
                    footer: '注: 所有时间相关模板均基于内容的发布时间；数值型模板支持{syntax}语法指定前导零宽度（如{example}）'
                },
                toast: {
                    copied: '已复制',
                },
            },
            "no-cover-file": '不下载封面图文件',
            "download-original-image": {
                label: '下载原图',
                caption: '仅对图片类型的附件生效；视频、压缩包等其他类型附件始终下载原文件',
            },
            "abort-files": {
                label: '取消任务时，如何处理已下载文件',
                caption: '部分下载器可能不支持此功能',
                options: {
                    prompt: '每次都询问',
                    delete: '删除',
                    preserve: '保留',
                },
            },
            concurrent: {
                label: '最大并行下载数量',
                caption: '最多同时下载几个文件',
                "feature-not-supported": {
                    browser: '当前下载器（{provider}）不支持修改此设置',
                    fsa: '当前下载器（{provider}）不支持修改此设置',
                    aria2: '您当前的下载器是{provider}，请通过服务端配置文件或者专业Aria2界面调整此设置',
                },
            },
            "text-content": {
                label: '同时下载帖子的文字内容',
                caption: '使用文件命名功能自定义文件名时，此文件的文件原名为content.txt/content.html',
                "feature-not-supported": {
                    browser: '当前下载器（{provider}）不支持修改此设置',
                    fsa: '当前下载器（{provider}）不支持修改此设置',
                    aria2: '{provider} 不支持此功能',
                },
                options: {
                    none: '不下载文字内容',
                    txt: '下载为txt文件',
                    html: '下载为html文件',
                },
            },
            "remember-download-options": {
                label: '记住上次的下载选项',
                caption: '关闭后，自定义下载默认全选',
            },
            "auto-retry": {
                label: '自动重试次数',
                caption: '每个失败文件（或展开失败的任务）最多自动重试几次；设置为0则不自动重试；设置为负数则无限自动重试',
            },
            group: '常规设置',
        },
        provider: {
            browser: {
                settings: {
                    label: '下载器: 浏览器内置下载器',
                    zip: {
                        label: '下载为 zip 文件',
                        caption: '把本次下载的所有文件打包成一个 zip 文件保存，压缩包内保留文件命名生成的目录结构；内容会先暂存在浏览器存储里，超大合集建议分帖下载',
                        packing: '正在生成压缩包',
                        toast: {
                            saved: {
                                title: '压缩包已保存',
                                message: '已保存为 {name}',
                                "message-with-skipped": '已保存为 {name}（跳过 {count} 个未成功的文件）',
                            },
                            failed: {
                                title: '压缩包生成失败',
                                message: '无法生成压缩包（{reason}）',
                            },
                            "too-large": {
                                title: '压缩包生成失败',
                                message: '压缩包过大（上限约 2 GB），请分帖下载',
                            },
                            incomplete: {
                                title: '有 {count} 个文件未成功',
                                message: '可在任务的「更多」菜单里打包已完成的文件',
                            },
                        },
                    },
                }
            },
            fsa: {
                settings: {
                    label: '下载器: File System API',
                    directory: {
                        label: '下载文件夹',
                        caption: '点击更改下载文件保存位置',
                        "not-selected": '尚未选择文件夹',
                    },
                    "permission-check": {
                        label: '检查文件夹权限',
                        caption: '如果下载时无法正常触发授权、且保存文件出错，点这里',
                        button: '授权',
                        toast: {
                            granted: {
                                title: '权限检查',
                                message: '权限已授予',
                            },
                            failed: {
                                title: '权限检查',
                                message: '无法获取可读写的文件夹权限',
                            },
                        },
                    },
                },
                recovery: {
                    label: '重新选择下载目录',
                    title: '下载目录无法写入',
                    message: '当前下载目录不可用，请重新选择下载位置',
                    accept: '重新选择目录并重试',
                },
            },
            aria2: {
                settings: {
                    label: '下载器: Aria2',
                    "disabled-text": 'Aria2并不是当前下载器',
                    endpoint: {
                        label: 'Aria2服务器',
                        caption: '服务端的链接，同时支持http(s)/ws(s)协议',
                    },
                    secret: {
                        label: '密钥',
                        caption: '留空则不使用密钥',
                    },
                    dir: {
                        label: '下载位置',
                        caption: '存储下载文件的文件夹路径，留空以不指定下载位置',
                        help: dedent`
                            如果您曾在Aria2服务端配置过下载位置，此选项会覆盖您的服务端配置
                            如需使用服务端配置，请将此选项留空
                            <span class="font-bold">请注意：如果您希望通过自定义文件名创建文件夹，那么此项不可省略，否则自定义文件夹将会在aria2运行目录而非服务端配置的下载目录下创建</span>
                        `.replaceAll('\n', '<br>'),
                    },
                    interval: {
                        label: '任务刷新间隔（秒）',
                        caption: '下载时，每隔多长时间刷新一下任务进度',
                    },
                    "connection-test": {
                        label: '测试连接',
                        caption: '使用当前配置尝试连接Aria2服务器',
                        button: '测试',
                        toast: {
                            granted: {
                                title: '连接成功',
                                message: '已连接到Aria2服务器，版本 {version}',
                            },
                            failed: {
                                title: '连接失败',
                                message: '无法连接，请检查配置',
                            },
                        },
                    },
                }
            },
        },
    },
    sites: {
        settings: {
            label: '站点设置',
        },
    },
    creator: {
        name: '创作者页面',
        gui: {
            download: '下载',
            "select-all-pages": {
                summary: '全选所有页',
                detail: '正在加载全部分页数据...',
            },
            "posts-selector": {
                header: '选择要下载的帖子',
                buttons: {
                    cancel: '取消',
                    download: '下载',
                },
            },
        },
    },
    post: {
        name: '帖子页面',
        gui: {
            download: '下载',
        },
    },
    debugging: {
        name: '调试',
        settings: {
            "group-log": '日志',
            "save-logs": {
                label: '记录日志',
                caption: '将运行日志保存在脚本存储空间中，以便导出；非必要不开启，存储过多的日志会导致脚本速度变慢',
            },
            "export-logs": {
                label: '导出日志',
                caption: '如需反馈bug，请先开启上方的“记录日志”按钮，然后在刷新页面后触发一遍bug，最后点击此处导出日志文件进行反馈',
                button: '导出',
            },
            "clear-logs": {
                label: '清空日志',
                caption: '如果不再需要已记录的日志，可点击这里删除',
                button: '清空',
                cleared: {
                    summary: '日志清理',
                    detail: '已删除所有日志，释放 {size} 空间'
                }
            },
        },
    },
    self: {
        name: '关于',
        settings: {
            label: '关于',
            version: {
                label: '版本号',
            },
            github: {
                label: 'Github 仓库',
            },
            greasyfork: {
                label: 'Greasyfork 脚本',
            },
        },
    },
};
