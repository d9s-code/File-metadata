import enum


class Role(str, enum.Enum):
    admin = "admin"
    editor = "editor"
    viewer = "viewer"


class PriType(str, enum.Enum):
    fixed = "fixed"
    stagger = "stagger"
    cw = "cw"
    xlet = "xlet"


class TestRecordModeLinkType(str, enum.Enum):
    """Why a Test Record is linked to a Mode: `exercised` means the Mode was
    tested as-is; `derived` means the Mode's values themselves are explained
    by (came out of) that test's findings, rather than a Source's data.
    """

    exercised = "exercised"
    derived = "derived"


class ElementType(str, enum.Enum):
    rf = "rf"
    pw = "pw"
    pri = "pri"
    scan = "scan"


class ElementVariant(str, enum.Enum):
    """Which measurement basis a parametric-set Element represents. Imported
    Elements may carry several variants of the same element_type (e.g. RF
    typical + RF extreme as separate rows); manually-entered Elements
    typically leave this unset.
    """

    typical = "typical"
    discrete = "discrete"
    most_probable = "most_probable"
    extreme = "extreme"
    intercept = "intercept"
    analysis = "analysis"
    other = "other"


class EmitterStatus(str, enum.Enum):
    draft = "draft"
    in_review = "in_review"
    # Some of it is ready for use (said which in the note), the rest isn't yet.
    partially_operational = "partially_operational"
    validated = "validated"
    deprecated = "deprecated"


# Statuses' names, colours and allowed moves are set by Admins (see
# app/services/statuses.py); these enums name the built-in keys the app
# gives meaning to.


class MdfStatus(str, enum.Enum):
    draft = "draft"
    pending_review = "pending_review"
    approved = "approved"
    released = "released"
    deprecated = "deprecated"


class VersionedEntityType(str, enum.Enum):
    emitter = "emitter"
    platform = "platform"
    mdf = "mdf"


class AmbiguityScopeType(str, enum.Enum):
    emitter = "emitter"
    platform = "platform"
    mdf = "mdf"


class AmbiguityRunStatus(str, enum.Enum):
    pending = "pending"
    complete = "complete"
    failed = "failed"


class AmbiguitySeverity(str, enum.Enum):
    none = "none"
    low = "low"
    medium = "medium"
    high = "high"
    exact_overlap = "exact_overlap"


class TestType(str, enum.Enum):
    simulation = "simulation"
    lab_bench = "lab_bench"
    live_range = "live_range"
    field_exercise = "field_exercise"
    intercept = "intercept"


class TestResult(str, enum.Enum):
    pass_ = "pass"
    fail = "fail"
    partial = "partial"
    inconclusive = "inconclusive"


class TestScopeType(str, enum.Enum):
    emitter = "emitter"
    mdf = "mdf"


class AuditAction(str, enum.Enum):
    create = "create"
    update = "update"
    delete = "delete"
    restore = "restore"
    status_change = "status_change"
    commit = "commit"
    login = "login"
    login_failed = "login_failed"
    logout = "logout"
    checkout = "checkout"
    checkin = "checkin"
    discard = "discard"
    revert = "revert"
    fork = "fork"
    download = "download"


class AuditEntityType(str, enum.Enum):
    """The "group" an audit entry is filed under. A flat list underneath
    (see AuditLog) — this enum is what the UI groups/subgroups by.
    """

    emitter = "emitter"
    emitter_note = "emitter_note"
    ew_group = "ew_group"
    operational_mode = "operational_mode"
    operational_mode_comment = "operational_mode_comment"
    scan = "scan"
    # Function Groups were removed; kept so their older audit entries still read.
    function_group = "function_group"
    ambiguity_finding = "ambiguity_finding"
    customer = "customer"
    function_code = "function_code"
    intercept = "intercept"
    intercept_entry = "intercept_entry"
    intercept_note = "intercept_note"
    source = "source"
    source_note = "source_note"
    source_group = "source_group"
    mode_element = "mode_element"
    mode = "mode"
    mode_generation_batch = "mode_generation_batch"
    platform = "platform"
    platform_link = "platform_link"
    platform_note = "platform_note"
    mdf = "mdf"
    mdf_link = "mdf_link"
    status_definition = "status_definition"
    milestone = "milestone"
    mdf_note = "mdf_note"
    test_record = "test_record"
    test_line = "test_line"
    prs_import = "prs_import"
    import_batch = "import_batch"
    parameter_sequence = "parameter_sequence"
    user = "user"
    auth = "auth"
    backup = "backup"
    task = "task"
    dwell_file = "dwell_file"
    dwell_strategy = "dwell_strategy"
    dwell_strategy_note = "dwell_strategy_note"
    # A sync from the standalone (offline) app.
    sync = "sync"
    # A whole recording (CSV file) uploaded to snip intercepts from.
    recording = "recording"
    attachment = "attachment"
    setting = "setting"
    # A test run being filled in, before it's logged.
    test_draft = "test_draft"
    ambiguity_run = "ambiguity_run"
    # The copy of the Outline documentation the AI is given.
    documentation = "documentation"
    # What the sensor can tell apart, and the tests that measure it.
    sensor_profile = "sensor_profile"
    characterization_test = "characterization_test"
    # What an analyst told the AI chat it got wrong about an Emitter.
    ai_correction = "ai_correction"
    # The AI's synopsis of an Emitter, as written and as an analyst edited it.
    emitter_synopsis = "emitter_synopsis"
