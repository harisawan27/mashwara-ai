"""Regression tests for canonical MIME types used by attachment ingestion."""

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.dirname(__file__)))

from google.genai.types import UploadToFileSearchStoreConfig  # noqa: E402
from tools.storage import ALLOWED_EXTENSIONS, get_attachment_mime_type  # noqa: E402


DOCUMENT_MIME_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


class AttachmentIngestionMimeTests(unittest.TestCase):
    def test_every_allowed_extension_has_a_canonical_mime_type(self):
        for extension, expected_mime in ALLOWED_EXTENSIONS.items():
            with self.subTest(extension=extension):
                self.assertEqual(get_attachment_mime_type(f"sample{extension}"), expected_mime)

    def test_document_formats_have_expected_mime_types(self):
        for extension, expected_mime in DOCUMENT_MIME_TYPES.items():
            with self.subTest(extension=extension):
                self.assertEqual(get_attachment_mime_type(f"sample{extension}"), expected_mime)

    def test_genai_upload_config_accepts_explicit_mime_type(self):
        for extension, expected_mime in DOCUMENT_MIME_TYPES.items():
            with self.subTest(extension=extension):
                config = UploadToFileSearchStoreConfig(
                    display_name=f"sample{extension}",
                    mime_type=get_attachment_mime_type(f"sample{extension}"),
                )
                self.assertEqual(config.mime_type, expected_mime)

    def test_unknown_extension_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unsupported attachment file type"):
            get_attachment_mime_type("sample.unknown")


if __name__ == "__main__":
    unittest.main()
