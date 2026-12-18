name: Sync NFL Games

on:
  schedule:
    # Cada 15 minutos entre 16:00 y 05:59 UTC (10:00 AM - 11:59 PM CDMX, UTC-6)
    - cron: '*/15 16-23,0-5 * * *'
  workflow_dispatch:
    inputs:
      week:
        description: 'Semana NFL (1-18, vacío = semana actual, o "all")'
        required: false
        default: ''

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install firebase-admin
        run: npm install firebase-admin --no-save

      - name: Run NFL sync script
        env:
          FIREBASE_SERVICE_ACCOUNT: ${{ secrets.FIREBASE_SERVICE_ACCOUNT }}
          NFL_WEEK: ${{ github.event.inputs.week || '' }}
          FORCE_SYNC: ${{ github.event_name == 'workflow_dispatch' && 'true' || 'false' }}
        run: node .github/scripts/sync-nfl.js
