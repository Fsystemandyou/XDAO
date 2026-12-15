@echo off
rem X DAO: starts the three parts of the system, each in its own window:
rem   panel      - the panel server, http://127.0.0.1:8080
rem   dispatcher - plans the work, labels posts, runs threads
rem   agent      - reads X in an Edge window
rem Double-click to run. To stop a part, close its window.
rem Do not run it twice: a second panel and a second agent stop with an error
rem (the port and the browser profile are taken), a second dispatcher exits by itself.
rem What the dispatcher and the agent print is also kept in logs\worker.log and logs\agent.log.
cd /d "%~dp0.."
start "X DAO panel" cmd /k "npm start"
start "X DAO dispatcher" cmd /k "npm run worker"
start "X DAO agent" cmd /k "npm run agent"
