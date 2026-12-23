[ -r /usr/share/bash-completion/bash_completion ] && . /usr/share/bash-completion/bash_completion
HISTSIZE=5000 HISTCONTROL=ignoreboth:erasedups
shopt -s histappend checkwinsize globstar
alias ls='ls --color=auto' ll='ls -lh --color=auto' la='ls -lah --color=auto' grep='grep --color=auto' ip='ip -c'
_ps() { local r=$?; PS1='\[\e[38;5;215m\]\w\[\e[0m\] '; ((r)) && PS1+='\[\e[38;5;174m\]'"$r"'\[\e[0m\] '; PS1+='\[\e[38;5;109m\]❯\[\e[0m\] '; [ "$TERM" = linux ] && PS1=${PS1/❯/>}; [ "$TERM" = linux ] || printf "\e]0;\a"; }
PROMPT_COMMAND=_ps
[ "$SHLVL" = 1 ] && [ -z "$VESPER_GREETED" ] && [ "$(tty)" = /dev/hvc0 ] && export VESPER_GREETED=1 && welcome
[ "$SHLVL" = 1 ] && [ "$(tty)" = /dev/tty1 ] && welcome
:
