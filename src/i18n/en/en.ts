import dedent from "dedent";

export default {
    components: {
        "posts-selector": {
            "selection-buttons": {
                "select-all-pages": 'Select all pages',
                "select-all": 'Select All',
                "clear-all-pages": 'Clear all pages',
                clear: 'Clear',
            },
            list: {
                search: 'Search'
            },
            buttons: {
                "open-post": 'Open Post Page',
                ok: 'OK',
                cancel: 'Cancel',
            },
            "image-loading": 'Loading...',
        }
    },
    api: {
        name: 'Pawchive/Kemono API',
        settings: {
            "group-cache": 'Cache',
            "api-cache-expires": {
                label: 'API Cache Expiration',
                caption: 'Unit: minutes; expired cache will be automatically cleared',
            },
            "clear-api-cache": {
                label: 'Clear API Cache',
                caption: 'Ensure the latest data is fetched from the server',
                button: 'Clear',
                cleared: {
                    summary: 'API Cache Cleared',
                    detail: 'Cleared {count} cache entries',
                },
            },
        },
    },
    settings: {
        name: 'Settings',
        menu: {
            label: 'Settings',
        },
        gui: {
            title: 'Settings',
            "tabpanel-placeholder": 'Select a module to access its settings',
            "no-items-placeholder": 'Settings list is empty',
            "reload-to-apply": 'Changes to this setting will take effect after refreshing the page',
            "help-header": 'Help - {name}',
            "mobile-dialog": {
                ok: 'Save',
                cancel: 'Cancel',
            },
            "value-string": {
                switch: {
                    true: 'Enabled',
                    false: 'Disabled',
                }
            }
        }
    },
    appearance: {
        settings: {
            label: 'Appearance',
            group: 'General',
            language: {
                label: 'Interface Language',
                caption: 'Switch the display language of the script interface',
                options: {
                    auto: 'Follow System',
                    'zh-Hans': 'Simplified Chinese',
                    'zh-Hant': 'Traditional Chinese',
                    en: 'English',
                },
            },
            "dark-mode": {
                label: 'Dark Mode',
                caption: 'Switch between light and dark display',
                options: {
                    system: 'Follow System',
                    light: 'Light',
                    dark: 'Dark',
                },
            },
            "theme-color": {
                label: 'Accent Color',
                caption: 'Switch the accent color of the script interface',
                options: {
                    default: 'Kemono Orange',
                    blue: 'Blue',
                    green: 'Green',
                    purple: 'Purple',
                    pawchive: 'Pawchive Pink',
                    custom: 'Custom',
                },
            },
            "custom-color": {
                label: 'Custom Accent Color',
                caption: 'Applies when accent color is set to Custom',
            },
        },
    },
    misc: {
        settings: {
            label: 'Auxiliary',
            "download-guard": 'Download Guard',
            "confirm-close": {
                label: 'Confirm Before Closing',
                caption: 'When tasks are downloading or paused, prompt for confirmation before the tab is closed',
            },
            "title-indicator": {
                label: 'Title Indicator',
                caption: 'Prefix the tab title with [↓] while downloading and [⏸] while paused',
            },
        },
    },
    downloader: {
        "show-ui": 'Download Manager',
        name: 'Downloader',
        gui: {
            title: 'Downloader',
            "title-detail": 'Task Detail - {name}',
            "title-detail-noname": 'Task Detail',
            back: 'Back',
            "retry-all": 'Retry all',
            "retry-all-running": 'Retrying {retried}/{total}',
            "retry-all-done": 'Retry finished',
            "retry-all-detail": '{succeeded} succeeded, {failed} still failed, {skipped} skipped',
            "retry-all-cancel": 'Cancel retry',
            "retry-all-cancelled": 'Retry cancelled',
            "retry-all-empty": 'No failed tasks',
            "failed-summary": '{roots} failed tasks · {files} failed files',
            tabs: {
                active: 'Active',
                init: 'Initializing',
                queue: 'Queued',
                paused: 'Paused',
                ongoing: 'Downloading',
                complete: 'Completed',
                aborted: 'Aborted',
                error: 'Error',
                finalizing: 'Finalizing'
            },
            "task-component": {
                common: {
                    caption: 'Progress: {percentage}%, {finished} / {total}',
                    unknown: 'Unknown',
                    init: 'Initializing',
                    queue: 'Queued',
                    ongoing: 'Downloading',
                    paused: 'Paused',
                    complete: 'Completed',
                    aborted: 'Aborted',
                    error: 'Error',
                    finalizing: 'Finalizing',
                    "pack-archive": 'Package finished files as zip',
                    "repack-archive": 'Rebuild zip archive',
                    "title-nodata": 'Waiting for task information',
                    "caption-nodata": 'service: {service}, creator id: {creatorId}, post id: {postId}',
                    pause: 'Pause',
                    unpause: 'Resume',
                    retry: 'Retry',
                    "retry-count": 'Retry {used}/{max}',
                    "retry-infinite": 'Retrying (infinite)',
                    "force-retry": 'Force retry',
                    more: 'More',
                    copied: 'Copied',
                    "error-with-status": '{label} (HTTP {status})',
                    "error-expand": 'Failed to load task info: {reason}',
                    "error-summary-files": '{succeeded} succeeded / {failed} failed / {total} files',
                    "error-summary-files-aborted": '{succeeded} succeeded / {failed} failed / {aborted} cancelled / {total} files',
                    "error-summary-resources": '{count} subtasks failed to load',
                    "error-summary-resources-append": ', plus {count} subtasks failed to load',
                    "error-summary-with-reason": '{summary} ({reason})',
                    "dropped-by-engine": 'Skipped {count} item(s) — not supported by the current downloader',
                    "engine-tooltip": 'Downloader used by this task',
                    "selection-tag": 'Only {types}',
                    "list-separator": ', ',
                    "rebind-unsupported-save": '{provider} does not support saving text content, so this file cannot be re-downloaded with the current downloader',
                    "rebind-unsupported-download": '{provider} does not support downloading files, so this file cannot be re-downloaded with the current downloader',
                    "error-reason-mixed": '{label} and {count} error types total',
                    errors: {
                        network: 'Network connection lost',
                        timeout: 'Request timed out',
                        http: 'Server returned an error',
                        "rate-limit": 'Too many requests',
                        auth: 'Access denied',
                        "not-found": 'Resource not found',
                        fs: 'Local file read/write failed',
                        quota: 'Storage quota exceeded',
                        permission: 'File access permission denied',
                        unsupported: 'This operation is not supported by the current downloader',
                        aborted: 'Download cancelled',
                        unknown: 'Unknown error',
                    },
                    "confirm-delete-files": 'Also delete downloaded files',
                    "confirm-restart": {
                        label: 'Redownload',
                        message: 'Are you sure you want to restart the download task <span class="text-primary">{name}</span>?<br>Current progress will be lost.',
                        header: 'Confirm Redownload',
                        accept: 'Restart',
                        reject: 'Cancel',
                    },
                    "confirm-rebind": {
                        label: 'Redownload with the current downloader',
                        message: 'Redownload the task <span class="text-primary">{name}</span> with the current downloader?<br>The task and all files it contains will be downloaded again from scratch into the new downloader\'s folder;<br>Downloaders vary in what they can download, so the number and numbering of files may change.',
                        header: 'Redownload with the Current Downloader',
                        accept: 'Redownload',
                        reject: 'Cancel',
                    },
                    "confirm-abort": {
                        label: 'Abort Download',
                        message: 'Are you sure you want to abort the task <span class="text-primary">{name}</span>?<br>Resuming is not supported; restarting will start from the beginning.',
                        header: 'Confirm Abort',
                        accept: 'Abort',
                        reject: 'Cancel',
                    },
                    "confirm-remove": {
                        label: 'Remove Task',
                        message: 'Are you sure you want to remove the task <span class="text-primary">{name}</span>?<br>The task will be permanently removed.',
                        header: 'Confirm Removal',
                        accept: 'Remove',
                        reject: 'Cancel',
                    },
                    recovery: {
                        reject: 'Later',
                        done: 'Download folder updated, retrying {count} file(s)',
                        cancelled: 'Download folder unchanged',
                        failed: 'Failed to change the download folder',
                    }
                },
                save: {
                    caption: {
                        ongoing: 'Saving file...',
                        complete: 'File saved',
                    },
                },
                file: {
                    caption: 'Progress: {percentage}%, {finished} / {total}',
                    copyLink: 'Copy download link',
                },
                post: {
                    caption: '{total} files total, {finished} downloaded',
                    "caption-aborted": ', {aborted} aborted',
                },
                posts: {
                    caption: '{total} posts total, {finished} downloaded',
                    "caption-aborted": ', {aborted} aborted',
                },
                resource: {
                    caption: '{total} items total, {finished} downloaded',
                    "caption-aborted": ', {aborted} aborted',
                    "caption-finalizing": 'Processing {finished} / {total}',
                },
                "resource-types": {
                    post: 'Post',
                    posts: 'Posts',
                    creator: 'Creator',
                    server: 'Server',
                    channel: 'Channel',
                },
            }
        },
        "download-options": {
            title: 'Select content to download',
            "types-label": 'Filter downloads by file type',
            "select-all": 'Select all',
            clear: 'Clear',
            "by-extension": 'Extensions',
            "extension-count": '{selected} / {total} extensions selected',
            "selected-files": '{selected} / {total} files selected',
            "empty-selection": 'No files selected',
            "download-all": 'Download all {total} files',
            "download-selected": 'Download {count} files',
            download: 'Download',
            cancel: 'Cancel',
            "no-extension": '(no extension)',
            "button-label": 'Custom download',
            categories: {
                image: 'Images',
                video: 'Videos',
                audio: 'Audio',
                archive: 'Archives',
                text: 'Text',
                other: 'Other',
            },
        },
        settings: {
            label: 'Downloader',
            "feature-not-supported": 'The current downloader ({provider}) does not support this setting',
            provider: {
                label: 'Downloader',
                caption: 'Uses the browser default downloader by default; others have their own advantages but need compatibility testing. Switching only affects new downloads, while started tasks finish with their original downloader.',
                options: {
                    browser: 'Browser Built-in',
                    fsa: 'File System API',
                    aria2: 'Aria2 RPC',
                },
                help: {
                    instruction: 'Downloaders differ in what they support. Compatibility tested for your browser/manager:',
                    table: {
                        corner: {
                            provider: 'Downloader',
                            support: 'Features',
                        },
                        provider: {
                            browser: 'Built-in',
                            fsa: 'File System API',
                            aria2: 'Aria2 RPC',
                        },
                        support: {
                            self: 'Availability',
                            pause: 'Pause/Resume',
                            "abort-files": 'Delete files on abort',
                            dir: 'Create directory structure',
                        },
                    },
                    questionable: 'Compatibility is not 100% guaranteed; please test manually.',
                    aria2NeedInstall: dedent`
                        Aria2 needs to be installed and configured manually.
                        Using a professional Aria2 GUI client is recommended.
                    `.replaceAll('\n', '<br>'),
                    fsaMobile: 'Mobile browsers may experience file I/O issues.',
                },
            },
            filename: {
                label: 'Filenaming',
                caption: 'Use templates for custom filenaming. Clear to restore defaults.',
                help: {
                    header: dedent`
                        You can use slashes to create directory structures: "\" for Windows, "/" for Apple/Linux/Android.
                        If folders are not created despite using slashes, please try switching to another downloader, such as File System API or Aria2.
                        The following recommended template variables can be used in custom filenames (case-insensitive). Keep the curly braces (click to copy):
Each site adapter provides as many of these variables as possible; the site-specific template (in each site's settings group) takes priority over the general one.
                    `.replaceAll('\n', '<br>'),
                    markup: 'Template',
                    desc: 'Description',
                    templates: {
                        PostID: 'Post Content ID',
                        CreatorID: 'Creator ID',
                        Service: 'Platform (e.g., "fanbox", "fantia")',
                        P: 'File index in current directory; use {syntax} etc. to pad with leading zeros',
                        Name: 'Original filename on server',
                        Base: 'Filename without extension (e.g., "abc" from "abc.jpg")',
                        Ext: 'File extension (e.g., "jpg")',
                        Title: 'Post Title',
                        Creator: 'Creator Name',
                        Year: '4-digit Year',
                        Month: '2-digit Month',
                        Date: '2-digit Date',
                        Hour: '2-digit Hour',
                        Minute: '2-digit Minute',
                        Second: '2-digit Second',
                        Timestamp: 'Numeric Timestamp',
                        Timetext: 'Textual Timestamp',
                    },
                    footer: 'Note: All time-related templates are based on the content publish date. Numeric templates support {syntax} syntax to set leading-zero width (e.g. {example}).'
                },
                toast: {
                    copied: 'Copied',
                },
            },
            "no-cover-file": 'Do not download cover images',
            "download-original-image": {
                label: 'Download original images',
                caption: 'Applies only to image attachments; videos, archives, and other non-image attachments are always downloaded from their original source',
            },
            "abort-files": {
                label: 'Action on task abort',
                caption: 'May not be supported by all downloaders',
                options: {
                    prompt: 'Always ask',
                    delete: 'Delete downloaded files',
                    preserve: 'Keep downloaded files',
                },
            },
            concurrent: {
                label: 'Max Concurrent Downloads',
                caption: 'Number of files to download simultaneously',
                "feature-not-supported": {
                    browser: 'The current downloader ({provider}) does not support this setting',
                    fsa: 'The current downloader ({provider}) does not support this setting',
                    aria2: 'Using {provider}? Adjust this via server config or Aria2 GUI.',
                },
            },
            "text-content": {
                label: 'Download post text content',
                caption: 'Filename will be content.txt/content.html unless customized.',
                "feature-not-supported": {
                    browser: 'The current downloader ({provider}) does not support this setting',
                    fsa: 'The current downloader ({provider}) does not support this setting',
                    aria2: 'Not supported by {provider}',
                },
                options: {
                    none: 'None',
                    txt: 'Download as .txt',
                    html: 'Download as .html',
                },
            },
            "remember-download-options": {
                label: 'Remember last download options',
                caption: 'When off, Custom download selects all by default',
            },
            "auto-retry": {
                label: 'Auto-Retry Attempts',
                caption: 'Maximum automatic retries per failed file (or failed expansion); set to 0 to disable auto-retry; set to a negative value for infinite retries',
            },
            group: 'General',
        },
        provider: {
            browser: {
                settings: {
                    label: 'Downloader: Browser Built-in',
                    zip: {
                        label: 'Download as a zip file',
                        caption: 'Package everything from this download into a single zip file, keeping the folder structure produced by the filename template. Contents are staged in browser storage first, so very large collections are better downloaded post by post',
                        packing: 'Building zip archive',
                        toast: {
                            saved: {
                                title: 'Zip archive saved',
                                message: 'Saved as {name}',
                                "message-with-skipped": 'Saved as {name} ({count} unsuccessful file(s) skipped)',
                            },
                            failed: {
                                title: 'Failed to build zip archive',
                                message: 'Could not build the zip archive ({reason})',
                            },
                            "too-large": {
                                title: 'Failed to build zip archive',
                                message: 'The archive is too large (limit about 2 GB); please download fewer posts at a time',
                            },
                            incomplete: {
                                title: '{count} file(s) did not succeed',
                                message: 'You can package the finished files from the task\'s "More" menu',
                            },
                        },
                    },
                }
            },
            fsa: {
                settings: {
                    label: 'Downloader: File System API',
                    directory: {
                        label: 'Download Folder',
                        caption: 'Click to change save location',
                        "not-selected": 'No folder selected',
                    },
                    "permission-check": {
                        label: 'Check Permissions',
                        caption: 'If authorization fails or errors occur, click here',
                        button: 'Authorize',
                        toast: {
                            granted: {
                                title: 'Permission Check',
                                message: 'Permission granted',
                            },
                            failed: {
                                title: 'Permission Check',
                                message: 'Unable to obtain read/write access',
                            },
                        },
                    },
                },
                recovery: {
                    label: 'Choose Download Folder',
                    title: 'Download Folder Is Not Writable',
                    message: 'The current download folder is unavailable. Please choose a new download location.',
                    accept: 'Choose Folder and Retry',
                },
            },
            aria2: {
                settings: {
                    label: 'Downloader: Aria2',
                    "disabled-text": 'Aria2 is not the current downloader',
                    endpoint: {
                        label: 'Aria2 Server',
                        caption: 'Server endpoint, supports http(s)/ws(s)',
                    },
                    secret: {
                        label: 'Secret',
                        caption: 'Leave blank if not used',
                    },
                    dir: {
                        label: 'Download Path',
                        caption: 'Path to store downloads; leave blank to use server default',
                        help: dedent`
                            This overrides the server-side configuration.
                            Leave blank to use the default server path.
                            <span class="font-bold">Note: Required for custom filename subdirectories, otherwise they will be created in the Aria2 execution root.</span>
                        `.replaceAll('\n', '<br>'),
                    },
                    interval: {
                        label: 'Refresh Interval (sec)',
                        caption: 'How often to refresh task progress',
                    },
                    "connection-test": {
                        label: 'Test Connection',
                        caption: 'Try connecting to the Aria2 server with current settings',
                        button: 'Test',
                        toast: {
                            granted: {
                                title: 'Success',
                                message: 'Connected to Aria2 server, version {version}',
                            },
                            failed: {
                                title: 'Failed',
                                message: 'Connection failed, check config',
                            },
                        },
                    },
                }
            },
        },
    },
    sites: {
        settings: {
            label: 'Site Settings',
        },
    },
    creator: {
        name: 'Creator Page',
        gui: {
            download: 'Download',
            "select-all-pages": {
                summary: 'Select all pages',
                detail: 'Loading all pagination data...',
            },
            "posts-selector": {
                header: 'Select posts to download',
                buttons: {
                    cancel: 'Cancel',
                    download: 'Download',
                },
            },
        },
    },
    post: {
        name: 'Post Page',
        gui: {
            download: 'Download',
        },
    },
    debugging: {
        name: 'Debug',
        settings: {
            "group-log": 'Logs',
            "save-logs": {
                label: 'Save Logs',
                caption: 'Saves logs to script storage for export; may slow down the script if kept on indefinitely',
            },
            "export-logs": {
                label: 'Export Logs',
                caption: 'To report a bug: enable logs, reproduce the bug, then click here to export',
                button: 'Export',
            },
            "clear-logs": {
                label: 'Clear Logs',
                caption: 'Delete recorded logs if no longer needed',
                button: 'Clear',
                cleared: {
                    summary: 'Logs Cleared',
                    detail: 'All logs deleted, {size} freed'
                }
            },
        },
    },
    self: {
        name: 'About',
        settings: {
            label: 'About',
            version: {
                label: 'Version',
            },
            github: {
                label: 'GitHub Repository',
            },
            greasyfork: {
                label: 'Greasyfork Script',
            },
        },
    },
};
