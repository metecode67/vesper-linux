[ -r /usr/share/bash-completion/bash_completion ] && . /usr/share/bash-completion/bash_completion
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
[ "$SHLVL" = 1 ] && [ -z "$VESPER_GREETED" ] && [ "$(tty)" = /dev/hvc0 ] && export VESPER_GREETED=1 && welcome
[ "$SHLVL" = 1 ] && [ "$(tty)" = /dev/tty1 ] && welcome
:
