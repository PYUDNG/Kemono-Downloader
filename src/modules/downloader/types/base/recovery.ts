/**
 * 失败修复动作
 *
 * 传输失败后，如果用户能就地修好环境（例如 File System API 重新选一次下载目录），
 * 传输实现用这个对象描述“问题是什么、按钮叫什么、修好之后做什么”。
 *
 * 传输层只负责描述能修什么；什么时候提示、修好后重试哪些任务，由 GUI 决定。
 */
export interface TaskRecovery {
    /** 稳定标识：同一个引擎 + 错误类别 + 动作只提示一次 */
    readonly id: string;

    /** 动作名，用于按钮/菜单项（已翻译） */
    readonly label: string;

    /** 提示标题，说明“哪里出了问题”（已翻译） */
    readonly title: string;

    /** 提示正文，说明原因与点了会发生什么（已翻译，允许 HTML） */
    readonly message: string;

    /** 确认按钮文案，如「重新选择目录并重试」（已翻译） */
    readonly acceptLabel: string;

    /**
     * 执行修复
     * @returns `true` 表示环境已修好，调用方可以重试失败的任务；`false` 表示用户放弃
     */
    run(): Promise<boolean>;
}
