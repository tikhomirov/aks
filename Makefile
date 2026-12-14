.DEFAULT_GOAL := help
.PHONY: help test check init

help: ## Show developer commands
	@printf 'Commands:\n  make test            Run all tests\n  make check           Check JavaScript syntax\n  make init            Set up AKS on this machine\n\nCLI:\n  ./bin/aks --help\n'

test: ## Run all tests
	npm test

check: ## Check JavaScript syntax
	npm run check

init: ## Set up AKS on this machine
	./bin/aks init
