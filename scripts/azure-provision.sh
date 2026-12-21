#!/usr/bin/env bash
# One-time Azure setup for .github/workflows/deploy-azure.yml (needs the Azure CLI, logged in).
# Creates: resource group, Container Registry (Basic), Container Apps environment, the web and
# relay apps (pulling from the registry with their managed identities), and an Entra app that
# GitHub Actions signs in as through OIDC, with Contributor on this resource group only.
# Prints the repository variables to set. Safe to re-run: existing resources are kept.
#
#   GITHUB_REPO=owner/SOL-sus ./scripts/azure-provision.sh
set -euo pipefail

RG=${AZURE_RESOURCE_GROUP:-rg-solsus-blitz}
LOCATION=${AZURE_LOCATION:-centralindia}
ENV_NAME=${AZURE_CONTAINERAPPS_ENV:-cae-solsus}
WEB_APP=${AZURE_WEB_APP:-solsus-web}
RELAY_APP=${AZURE_RELAY_APP:-solsus-relay}
REPO=${GITHUB_REPO:?set GITHUB_REPO=owner/name}
SP_NAME=${AZURE_DEPLOY_APP_NAME:-github-sol-sus-deploy}

az extension add --name containerapp --upgrade --only-show-errors
SUB=$(az account show --query id -o tsv)
TENANT=$(az account show --query tenantId -o tsv)

az group create -n "$RG" -l "$LOCATION" -o none
ACR=${AZURE_ACR_NAME:-$(az acr list -g "$RG" --query "[0].name" -o tsv)}
if [ -z "$ACR" ]; then
  ACR="solsus$(openssl rand -hex 4)"
  az acr create -n "$ACR" -g "$RG" --sku Basic --admin-enabled false -o none
fi
az containerapp env show -n "$ENV_NAME" -g "$RG" -o none 2>/dev/null ||
  az containerapp env create -n "$ENV_NAME" -g "$RG" -l "$LOCATION" -o none
DOMAIN=$(az containerapp env show -n "$ENV_NAME" -g "$RG" --query properties.defaultDomain -o tsv)

# First image, so the apps have something to run; the workflow replaces it on every deploy.
if ! az acr repository show -n "$ACR" --image sol-sus:latest -o none 2>/dev/null; then
  az acr build -r "$ACR" -t sol-sus:latest \
    --build-arg "NEXT_PUBLIC_MP_URL=wss://$RELAY_APP.$DOMAIN" \
    --build-arg "NEXT_PUBLIC_SOLANA_RPC_URL=https://rpc.magicblock.app/devnet" .
fi
IMAGE="$ACR.azurecr.io/sol-sus:latest"

# Rooms live in the relay's memory, so it runs exactly one replica.
az containerapp show -n "$RELAY_APP" -g "$RG" -o none 2>/dev/null ||
  az containerapp create -n "$RELAY_APP" -g "$RG" --environment "$ENV_NAME" --image "$IMAGE" \
    --registry-server "$ACR.azurecr.io" --registry-identity system \
    --target-port 3001 --ingress external --transport auto --min-replicas 1 --max-replicas 1 \
    --cpu 0.5 --memory 1.0Gi --command node --args server/mp-server.mjs \
    --env-vars PORT=3001 NODE_ENV=production "MP_WEB_URL=https://$WEB_APP.$DOMAIN" -o none
az containerapp show -n "$WEB_APP" -g "$RG" -o none 2>/dev/null ||
  az containerapp create -n "$WEB_APP" -g "$RG" --environment "$ENV_NAME" --image "$IMAGE" \
    --registry-server "$ACR.azurecr.io" --registry-identity system \
    --target-port 3000 --ingress external --min-replicas 1 --max-replicas 2 --cpu 0.5 --memory 1.0Gi -o none

APP_ID=$(az ad app list --display-name "$SP_NAME" --query "[0].appId" -o tsv)
[ -n "$APP_ID" ] || APP_ID=$(az ad app create --display-name "$SP_NAME" --query appId -o tsv)
az ad sp show --id "$APP_ID" -o none 2>/dev/null || az ad sp create --id "$APP_ID" -o none
SUBJECT="repo:${REPO}:environment:azure"
if ! az ad app federated-credential list --id "$APP_ID" --query "[].subject" -o tsv | grep -qx "$SUBJECT"; then
  NAME=$(printf '%s' "$REPO" | tr '/[:upper:]' '-[:lower:]')-azure
  az ad app federated-credential create --id "$APP_ID" -o none --parameters \
    "{\"name\":\"${NAME}\",\"issuer\":\"https://token.actions.githubusercontent.com\",\"subject\":\"${SUBJECT}\",\"audiences\":[\"api://AzureADTokenExchange\"]}"
fi
az role assignment create --assignee "$APP_ID" --role Contributor \
  --scope "/subscriptions/$SUB/resourceGroups/$RG" -o none

cat <<OUT

Web:   https://$WEB_APP.$DOMAIN
Relay: wss://$RELAY_APP.$DOMAIN

Create the "azure" environment in $REPO and set these repository variables (none is a secret):
  gh variable set AZURE_CLIENT_ID       -R $REPO -b $APP_ID
  gh variable set AZURE_TENANT_ID       -R $REPO -b $TENANT
  gh variable set AZURE_SUBSCRIPTION_ID -R $REPO -b $SUB
  gh variable set AZURE_RESOURCE_GROUP  -R $REPO -b $RG
  gh variable set AZURE_ACR_NAME        -R $REPO -b $ACR
OUT
