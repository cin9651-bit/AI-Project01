import shutil

from km.config import FILES_DIR


def save_file(doc_id, src_path):
    dest_dir = FILES_DIR / doc_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / src_path.name
    shutil.copy2(src_path, dest_path)
    return dest_path
