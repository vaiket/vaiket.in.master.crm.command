from fastapi import APIRouter,WebSocket,WebSocketDisconnect
router=APIRouter(tags=["realtime"])
@router.websocket("/ws/events")
async def events(websocket:WebSocket):
    await websocket.accept()
    try:
        while True:
            message=await websocket.receive_text(); await websocket.send_json({"type":"ack","event":message})
    except WebSocketDisconnect:return
