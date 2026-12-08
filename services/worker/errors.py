"""Failure text for system exceptions in jobs: a Chinese message for the reader. The raw text (server paths,
errno) goes to the log only."""

import errno

# jobs that read a file the user uploaded
UPLOAD_KINDS = ("import", "kb_import")


def system_failure(e: BaseException, kind: str | None = None) -> tuple[str, str] | None:
    """(code, message) for an OS-level exception (missing file, no permission, disk full, out of memory);
    None for anything else, whose own message is meant for the reader."""
    if isinstance(e, FileNotFoundError):
        if kind in UPLOAD_KINDS:
            return "FILE_MISSING", "原上传文件已不存在，请重新上传"
        return "FILE_MISSING", "所需文件已不存在，请重试"
    if isinstance(e, PermissionError):
        return "FILE_UNREADABLE", "服务器无法读取文件，请联系管理员"
    if isinstance(e, MemoryError):
        return "OUT_OF_MEMORY", "服务器内存不足，请缩小范围后重试"
    if isinstance(e, OSError):
        if e.errno == errno.ENOSPC:
            return "DISK_FULL", "服务器存储空间不足，请联系管理员"
        return "IO_ERROR", "服务器读写文件失败，请重试"
    return None

