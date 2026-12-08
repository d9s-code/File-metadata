"""Import every model module here so SQLAlchemy's mapper registry sees all
classes before relationships (declared as string references) are resolved.
Alembic's env.py imports this module to get the full metadata for autogenerate.
"""

from app.models.ai_chat import AiChat  # noqa: F401
from app.models.ambiguity import AmbiguityFinding, AmbiguityRun  # noqa: F401
from app.models.app_setting import AppSetting  # noqa: F401
from app.models.audit_log import AuditLog  # noqa: F401
from app.models.customer import Customer  # noqa: F401
from app.models.function_code import FunctionCode  # noqa: F401
from app.models.sensor import CharacterizationTest, SensorProfile  # noqa: F401
from app.models.ai_correction import AiCorrection  # noqa: F401
from app.models.emitter_synopsis import EmitterSynopsis  # noqa: F401
from app.models.pcl_rule import PclRule  # noqa: F401
from app.models.scenario import MdfTestPlatform, ScenarioEmitter, ScenarioReport  # noqa: F401
from app.models.dwell import (  # noqa: F401
    DwellFile,
    DwellFileStrategy,
    DwellFileVersion,
    DwellStrategy,
    DwellStrategyNote,
    DwellStrategyPlatform,
    DwellStrategyVersion,
    MdfDwellLink,
)
from app.models.emitter import Emitter  # noqa: F401
from app.models.emitter_note import EmitterNote  # noqa: F401
from app.models.emitter_version import EmitterCheckpoint, EmitterVersion  # noqa: F401
from app.models.ew_group import EwGroup  # noqa: F401
from app.models.emitter_scan import EmitterScan  # noqa: F401
from app.models.operational_mode import OperationalMode, OperationalModeComment  # noqa: F401
from app.models.import_batch import ImportBatch  # noqa: F401
from app.models.recording import Recording, RecordingReport  # noqa: F401
from app.models.attachment import Attachment  # noqa: F401
from app.models.mdf_plan import MdfGoal, MdfLogEntry  # noqa: F401
from app.models.intercept import (  # noqa: F401
    Intercept,
    InterceptEntry,
    InterceptEntryMode,
    InterceptNote,
    InterceptReport,
)
from app.models.knowledge import KnowledgeSection, KnowledgeSync  # noqa: F401
from app.models.mdf import Mdf, MdfPlatformLink, MdfVersion  # noqa: F401
from app.models.mdf_note import MdfNote  # noqa: F401
from app.models.platform_note import PlatformNote  # noqa: F401
from app.models.cartesian_run import CartesianRun  # noqa: F401
from app.models.mode import Mode, ModeElement, ModeExtraSource, ModeGenerationBatch, ModeLine  # noqa: F401
from app.models.parameter_sequence import ParameterSequence  # noqa: F401
from app.models.platform import Platform, PlatformEmitterLink, PlatformVersion  # noqa: F401
from app.models.source import Source  # noqa: F401
from app.models.status_definition import MilestoneCheck, MilestoneDefinition, StatusDefinition  # noqa: F401
from app.models.source_group import SourceGroup  # noqa: F401
from app.models.source_note import SourceNote  # noqa: F401
from app.models.task import Task, TaskNote  # noqa: F401
from app.models.test_line import TestLine  # noqa: F401
from app.models.test_record import (  # noqa: F401
    PlatformTest,
    TestRecord,
    TestRecordLine,
    TestRecordLineMode,
    TestRecordSignal,
    TestRecordMode,
    TestRunDraft,
)
from app.models.user import User  # noqa: F401
