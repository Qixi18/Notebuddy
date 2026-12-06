from fastapi import APIRouter

from app.api.v1 import (
    account_claims,
    agent,
    assistant,
    backup,
    config,
    conversations,
    courses,
    feedback,
    forest,
    forest_imports,
    generation,
    identity,
    jobs,
    knowledge,
    materials,
    notebook,
    quiz,
    terms,
)

router = APIRouter()
for module in (config, courses, materials, jobs, knowledge, notebook, generation, assistant, conversations, agent, feedback, backup, terms, forest, forest_imports, quiz, identity, account_claims):
    router.include_router(module.router)
