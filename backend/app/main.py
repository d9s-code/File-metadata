from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.build_info import build_info
from app.config import insecure_setting_problems, settings
from app.database import engine
from app.routers import (
    pcl,
    ai_chats,
    ai_corrections,
    synopsis,
    ambiguity,
    audit_log,
    auth,
    backups,
    customers,
    dashboard,
    dsl,
    dwells,
    emitter_checkpoints,
    emitter_scans,
    emitters,
    function_codes,
    ew_groups,
    imports,
    intercepts,
    mdfs,
    modes,
    operational_mode_comments,
    operational_modes,
    platform_tests,
    platforms,
    reports,
    search,
    sensor,
    source_groups,
    sources,
    statuses,
    attachments,
    mdf_plan,
    recordings,
    sync,
    tasks,
    test_drafts,
    test_lines,
    threat_priorities,
    test_records,
    trash,
    users,
)

if not settings.is_dev and (problems := insecure_setting_problems(settings)):
    raise RuntimeError(
        "Refusing to start: " + "; ".join(problems)
        + ". Generate a secret with `openssl rand -hex 32`, or set APP_ENV=dev for local development."
    )

app = FastAPI(
    title="RF Recognizer Emitter Profile Manager",
    docs_url="/docs" if settings.is_dev else None,
    redoc_url="/redoc" if settings.is_dev else None,
    openapi_url="/openapi.json" if settings.is_dev else None,
)

# JSON and text compressed (a list of Emitters or an audit page is a tenth
# of its size); files that are compressed already, or binary, go as they are.
app.add_middleware(
    GZipMiddleware,
    minimum_size=1024,
    exclude_content_types=(
        *DEFAULT_EXCLUDED_CONTENT_TYPES,
        "application/octet-stream",
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(sync.router)
app.include_router(recordings.router)
app.include_router(attachments.router)
app.include_router(mdf_plan.router)
app.include_router(tasks.people_router)
app.include_router(tasks.router)
app.include_router(users.router)
app.include_router(platforms.router)
app.include_router(emitters.router)
app.include_router(emitter_checkpoints.router)
app.include_router(ew_groups.router)
app.include_router(emitter_scans.router)
app.include_router(operational_modes.router)
app.include_router(operational_mode_comments.router)
app.include_router(sources.router)
app.include_router(source_groups.router)
app.include_router(customers.router)
app.include_router(imports.router)
app.include_router(intercepts.router)
app.include_router(modes.router)
app.include_router(dsl.router)
app.include_router(mdfs.router)
app.include_router(test_records.emitter_router)
app.include_router(test_records.mdf_router)
app.include_router(test_lines.router)
app.include_router(test_drafts.router)
app.include_router(platform_tests.router)
app.include_router(search.router)
app.include_router(reports.router)
app.include_router(ai_chats.router)
app.include_router(dashboard.router)
app.include_router(ambiguity.router)
app.include_router(pcl.router)
app.include_router(ambiguity.ai_router)
app.include_router(audit_log.router)
app.include_router(trash.router)
app.include_router(threat_priorities.router)
app.include_router(function_codes.router)
app.include_router(backups.router)
app.include_router(sensor.router)
app.include_router(ai_corrections.router)
app.include_router(synopsis.router)
app.include_router(backups.status_router)
app.include_router(dwells.router)
app.include_router(statuses.router)


@app.get("/version")
def version():
    """The build running: its commit and when it was built (both null on a
    build made without scripts/offline/build-images.sh, e.g. in development)."""
    return build_info()


@app.get("/health")
def health():
    """Up only if the database answers too — the container healthcheck uses this."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse({"status": "error", "database": "unreachable"}, status_code=503)
    return {"status": "ok", "database": "ok"}
