# Completion is 3800 lines long: the first Tab behind a command reads it, not the start of each shell
if [ -n "${BASH_VERSION-}" ] && [ -n "${PS1-}" ] && [ -z "${BASH_COMPLETION_VERSINFO-}" ] && [ -r /usr/share/bash-completion/bash_completion ]; then
	_later() { complete -r -D; . /usr/share/bash-completion/bash_completion; return 124; }
	complete -D -F _later
fi
