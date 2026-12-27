# Completion is 3800 lines long: the first Tab behind a command reads it, not the start of each shell
_later() { complete -r -D; . /usr/share/bash-completion/bash_completion; return 124; }
[ -r /usr/share/bash-completion/bash_completion ] && complete -D -F _later
HISTSIZE=5000 HISTCONTROL=ignoreboth:erasedups
shopt -s histappend checkwinsize globstar
alias ls='ls --color=auto' ll='ls -lh --color=auto' la='ls -lah --color=auto' grep='grep --color=auto' ip='ip -c'
# The prompt also tells the terminal where the shell is (OSC 7), and where prompts, commands and their output begin (OSC 133)
_ps() {
	local r=$?
	PS1='\[\e[38;5;215m\]\w\[\e[0m\] '; ((r)) && PS1+='\[\e[38;5;174m\]'"$r"'\[\e[0m\] '; PS1+='\[\e[38;5;109m\]❯\[\e[0m\] '
	if [ "$TERM" = linux ]; then PS1=${PS1/❯/>}; else PS1+='\[\e]133;B\a\]' PS0='\e]133;C\a'; printf '\e]133;D;%s\a\e]7;file://%s\a\e]0;\a\e]133;A\a' $r "${PWD//%/%25}"; fi
	history -a
}
PROMPT_COMMAND=_ps
# help alone or with a topic is Vesper's (/usr/bin/help).  For the shell's own commands it is the shell's, behind the example from there
help() {
	if (($# > 1)) || [[ $1 = -* ]]; then builtin help "$@"
	elif [ -z "$1" ] || ! builtin help "$1" > /dev/null 2>&1; then /usr/bin/help "$@"
	else /usr/bin/help --shell "$1" || builtin help "$1"; fi
}
if [ "$SHLVL" = 1 ] && [ -z "$VESPER_GREETED" ] && [[ /dev/fd/0 -ef /dev/hvc0 || /dev/fd/0 -ef /dev/tty1 ]]; then export VESPER_GREETED=1; welcome; fi
:
