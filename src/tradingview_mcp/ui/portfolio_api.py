import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from tradingview_mcp.core.services.quant_lab import run_lab
from tradingview_mcp.core.services.research_store import history

router = APIRouter(prefix="/api/lab")


class Filing(BaseModel):
    available: str
    margin: float = Field(allow_inf_nan=False)
    debt_equity: float = Field(allow_inf_nan=False)


class Request(BaseModel):
    symbols: list[str] = Field(default_factory=list, max_length=10)
    period: str = "5y"
    sectors: dict[str, str] = Field(default_factory=dict)
    filings: dict[str, list[Filing]] = Field(default_factory=dict)
    hypothesis: str = Field(default="", max_length=1000)
    trees: bool = False
    snapshot: str | None = None


@router.post("/run")
async def run(request: Request):
    try:
        return await asyncio.to_thread(run_lab, **request.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (RuntimeError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(
            502, "Research failed. Check market data and the experiment journal."
        ) from exc


@router.get("/runs")
def recent():
    return history()


@router.get("/runs/{run_id}")
def saved(run_id: int):
    try:
        return history(run_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
