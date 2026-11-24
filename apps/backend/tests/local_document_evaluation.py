"""Offline test and benchmark harness for the local parser adapters."""

import os

from app.document_processing.adapters import image, mineru, office, pdf
from app.document_processing.normalization.blocks import normalize_standard_blocks
from app.document_processing.normalization.sections import build_sections
from app.document_processing.quality import EngineState, assess
from app.document_processing.service import (
    _finish_parse_run,
    _store_figure,
    _store_render,
    engine_state,
)


def evaluate_local_parse(db, run, asset, path, *, title="", ocr_available=None,
                         vision_available=None, ocr_recognize=None):
    states = engine_state()
    ocr_ready = states.ocr.available if ocr_available is None else ocr_available
    vision_ready = states.vision.available if vision_available is None else vision_available
    doc_type = "image" if asset.media_type == "image" else path.suffix.lstrip(".").lower()
    context = pdf.ParseContext(asset_id=asset.id, parse_run_id=run.id, doc_type=doc_type,
                               title=title or asset.original_name, file_sha256=asset.sha256)
    if os.getenv("NOTEBOOK_DOCUMENT_PARSER") == "mineru":
        document = mineru.parse_document(path, context)
    elif doc_type in {"pdf", "image"}:
        parser = pdf.parse_pdf if doc_type == "pdf" else image.parse_image
        storage = {}
        if doc_type == "pdf":
            storage = {
                "render_store": lambda page, data: _store_render(asset.id, run.id, page, data),
                "figure_store": lambda page, data, ext: _store_figure(asset.id, run.id, page, data, ext),
            }
        document = parser(path, context, ocr_available=ocr_ready, vision_available=vision_ready,
                          ocr_recognize=ocr_recognize, **storage)
    else:
        document = office.parse_office(path, context)
    normalize_standard_blocks(document)
    document.sections = build_sections(document, document_title=context.title)
    document.quality = assess(document, engines=EngineState(ocr=states.ocr, vision=states.vision),
                              doc_type=doc_type, notes=list(document.warnings))
    return _finish_parse_run(db, run, document)
